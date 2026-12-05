"""Exercise real Makefile and shell entry points using controlled command doubles."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]


class CommandTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="platform tests ")
        self.addCleanup(self.temp.cleanup)
        self.directory = Path(self.temp.name)
        self.project = self.directory / "relocated project"
        self.project.mkdir()
        shutil.copy(ROOT / "Makefile", self.project)
        shutil.copy(ROOT / ".gitignore", self.project)
        shutil.copytree(ROOT / "scripts", self.project / "scripts")
        self.bin = self.directory / "bin"
        self.bin.mkdir()
        self.log = self.directory / "calls.jsonl"
        self.env = dict(os.environ, PATH=f"{self.bin}:{os.environ['PATH']}",
                        CALL_LOG=str(self.log), KUBECONFIG="/ambient/production",
                        TEST_CLUSTERS="", TEST_EXIT_CODE="0")
        # Each test owns its lab override; never inherit the caller's lab path.
        # Keep the explicit ambient KUBECONFIG above for isolation assertions.
        self.env.pop('LAB_KUBECONFIG', None)
        self.stub("go", '''import os,sys,json
if sys.argv[1:2]==['env']: sys.exit(0)
with open(os.environ['CALL_LOG'],'a') as f: f.write(json.dumps({'tool':'go','args':sys.argv[1:],'config':os.getenv('KUBECONFIG')})+'\\n')
assert open(os.environ['KUBECONFIG']).read().strip()=='kind-'+os.environ['KIND_CLUSTER']
sys.exit(int(os.environ['TEST_EXIT_CODE']))
''')
        self.stub("kind", '''import os,sys,json
args=sys.argv[1:]
with open(os.environ['CALL_LOG'],'a') as f: f.write(json.dumps({'tool':'kind','args':args,'config':os.getenv('KUBECONFIG')})+'\\n')
if args==['get','clusters']: print(os.environ['TEST_CLUSTERS'])
elif args[:2]==['get','kubeconfig']:
 if os.getenv('FAIL_EXPORT'): sys.exit(7)
 print('kind-'+args[args.index('--name')+1])
elif args[:2]==['create','cluster']:
 name=args[args.index('--name')+1]
 assert name not in os.environ['TEST_CLUSTERS'].splitlines()
 open(args[args.index('--kubeconfig')+1],'w').write('kind-'+name)
elif args[:2]==['delete','cluster']:
 assert args[args.index('--name')+1] not in os.environ['TEST_CLUSTERS'].splitlines()
else: sys.exit(9)
''')
        self.stub("kubectl", '''import os,sys,json
with open(os.environ['CALL_LOG'],'a') as f: f.write(json.dumps({'tool':'kubectl','args':sys.argv[1:],'config':os.getenv('KUBECONFIG')})+'\\n')
if sys.argv[1:]==['config','current-context']:
 print(os.getenv('TEST_CONTEXT') or open(os.environ['KUBECONFIG']).read().strip())
else: sys.exit(int(os.getenv('KUBECTL_EXIT','0')))
''')

    def stub(self, name, source):
        path = self.bin / name
        path.write_text('#!/usr/bin/env python3\n' + source)
        path.chmod(0o755)
        return path

    def run_cmd(self, args, cwd=None):
        return subprocess.run(args, cwd=cwd or self.project, env=self.env,
                              text=True, capture_output=True, check=False)

    def calls(self):
        return [json.loads(line) for line in self.log.read_text().splitlines()] if self.log.exists() else []

    def make(self, target, *variables):
        return self.run_cmd(['make', '--no-print-directory', '-o', 'manifests', '-o', 'generate',
                             '-o', 'fmt', '-o', 'vet', '-o', 'kustomize', target, *variables])

    def test_install_uninstall_fail_before_kubectl_even_with_partial_output(self):
        broken = self.stub('broken-kustomize', "import sys\nprint('kind: Broken')\nprint('deliberate build failure',file=sys.stderr)\nsys.exit(17)\n")
        for target in ['install', 'uninstall']:
            with self.subTest(target=target):
                result = self.make(target, f'KUSTOMIZE={broken}', f'KUBECTL={self.bin / "kubectl"}')
                self.assertNotEqual(result.returncode, 0, result.stdout)
                self.assertIn('deliberate build failure', result.stderr)
                self.assertFalse(any(c['tool'] == 'kubectl' for c in self.calls()))

    def test_kubectl_failures_propagate(self):
        builder = self.stub('kustomize', "print('apiVersion: v1\\nkind: List\\nitems: []')\n")
        self.env['KUBECTL_EXIT'] = '19'
        for target in ['install', 'uninstall']:
            with self.subTest(target=target):
                result = self.make(target, f'KUSTOMIZE={builder}', f'KUBECTL={self.bin / "kubectl"}')
                self.assertNotEqual(result.returncode, 0)
        self.assertEqual(len([c for c in self.calls() if c['tool'] == 'kubectl']), 2)

    def test_isolated_kubeconfig_exact_name_and_cleanup_on_test_failure(self):
        self.env.update(TEST_CLUSTERS='ai-self-service-test-e2e-other\nproduction', TEST_EXIT_CODE='23')
        result = self.make('test-e2e')
        self.assertNotEqual(result.returncode, 0)
        calls = self.calls()
        create = next(c for c in calls if c['args'][:2] == ['create', 'cluster'])
        self.assertEqual(create['args'][create['args'].index('--name') + 1], 'ai-self-service-test-e2e')
        test = next(c for c in calls if c['tool'] == 'go')
        self.assertNotEqual(test['config'], '/ambient/production')
        self.assertFalse(Path(test['config']).exists())
        delete = next(c for c in calls if c['args'][:2] == ['delete', 'cluster'])
        self.assertEqual(delete['args'][-1], 'ai-self-service-test-e2e')
        self.assertTrue(all(c['config'] == test['config'] for c in calls if c['tool'] in ('go', 'kubectl')))

    def test_existing_cluster_is_neither_used_nor_deleted(self):
        self.env['TEST_CLUSTERS'] = 'ai-self-service-test-e2e'
        result = self.make('test-e2e')
        self.assertEqual(result.returncode, 0, result.stderr)
        calls = self.calls()
        create = next(c for c in calls if c['args'][:2] == ['create', 'cluster'])
        name = create['args'][create['args'].index('--name') + 1]
        self.assertNotEqual(name, 'ai-self-service-test-e2e')
        self.assertEqual(next(c for c in calls if c['args'][:2] == ['delete', 'cluster'])['args'][-1], name)

    def test_wrapper_preserves_exact_exit_code_and_cleans_export_failure(self):
        self.env['TEST_EXIT_CODE'] = '23'
        result = self.run_cmd(['bash', 'scripts/test-e2e.sh', 'go', 'test'])
        self.assertEqual(result.returncode, 23)
        self.env['FAIL_EXPORT'] = 'yes'
        self.log.unlink()
        result = self.run_cmd(['bash', 'scripts/test-e2e.sh', 'go', 'test'])
        self.assertEqual(result.returncode, 7)
        self.assertTrue(any(c['args'][:2] == ['delete', 'cluster'] for c in self.calls()))
        self.assertFalse(any(c['tool'] == 'go' for c in self.calls()))
        self.assertEqual(list((self.project / '.build').iterdir()), [])

    def test_wrong_test_context_rejected_and_cleaned(self):
        self.env['TEST_CONTEXT'] = 'production'
        result = self.make('test-e2e')
        self.assertNotEqual(result.returncode, 0)
        self.assertFalse(any(c['tool'] == 'go' for c in self.calls()))
        self.assertTrue(any(c['args'][:2] == ['delete', 'cluster'] for c in self.calls()))

    def test_sourced_lab_environment_is_relocatable_and_checks_context(self):
        config = self.project / '.build/kubeconfig'
        config.parent.mkdir()
        config.write_text('kind-ai-workload-lab')
        self.env.pop('KUBECONFIG')
        script = self.project / 'scripts/lab-env.sh'
        result = self.run_cmd(['bash', '-c', 'source "$1" && printf "%s" "$KUBECONFIG"', 'bash', str(script)], self.directory)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout, str(config))
        override = self.directory / 'override'
        override.write_text('kind-ai-workload-lab')
        self.env['KUBECONFIG'] = 'override'
        result = self.run_cmd(['bash', '-c', 'source "$1" && printf "%s" "$KUBECONFIG"', 'bash', str(script)], self.directory)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout, str(override))
        self.env.update(KUBECONFIG='/ambient/production', LAB_KUBECONFIG='override')
        result = self.run_cmd(['bash', '-c', 'source "$1" && printf "%s" "$KUBECONFIG"', 'bash', str(script)], self.directory)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout, str(override))
        override.write_text('production')
        result = self.run_cmd(['bash', '-c', 'source "$1"', 'bash', str(script)], self.directory)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('expected kind-ai-workload-lab', result.stderr)

    def test_lab_callers_reject_wrong_context_before_other_commands(self):
        config = self.directory / 'wrong-config'
        config.write_text('production')
        self.env['LAB_KUBECONFIG'] = str(config)
        for name in ['validate-crd.sh', 'wait-workload.sh']:
            with self.subTest(script=name):
                result = self.run_cmd(['bash', str(self.project / 'scripts' / name), 'local-qwen'], self.directory)
                self.assertNotEqual(result.returncode, 0)
                self.assertIn('expected kind-ai-workload-lab', result.stderr)
        self.assertTrue(all(c['args'] == ['config', 'current-context'] for c in self.calls()))

    def test_kubeconfig_is_gitignored(self):
        self.run_cmd(['git', 'init', '-q'])
        result = self.run_cmd(['git', 'check-ignore', '.build/kubeconfig'])
        self.assertEqual(result.returncode, 0, result.stderr)
