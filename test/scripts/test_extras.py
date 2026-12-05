"""Local command/JWT regressions. These do not simulate a successful Gateway stand."""
import base64
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]


def decode(segment):
    return base64.urlsafe_b64decode(segment + '=' * (-len(segment) % 4))


class ExtraCommandTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='extra relocated ')
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name) / 'project'
        self.root.mkdir()
        for name in ['scripts', 'deploy']:
            shutil.copytree(ROOT / name, self.root / name)
        shutil.copy(ROOT / '.gitignore', self.root)
        self.build = self.root / '.build'
        self.build.mkdir()
        self.config = self.build / 'kubeconfig'
        self.config.write_text('kind-ai-workload-lab')
        self.bin = Path(self.temp.name) / 'bin'
        self.bin.mkdir()
        self.log = Path(self.temp.name) / 'calls.jsonl'
        self.env = dict(os.environ, PATH=f'{self.bin}:{os.environ["PATH"]}',
                        KUBECONFIG='/ambient/production', LAB_KUBECONFIG=str(self.config),
                        CALL_LOG=str(self.log))
        self.env.pop('TEAM_KEYS_DIR', None)
        self.stub('kubectl', '''import os,sys,json
args=sys.argv[1:]
with open(os.environ['CALL_LOG'],'a') as f: f.write(json.dumps({'tool':'kubectl','args':args,'config':os.getenv('KUBECONFIG')})+'\\n')
if args==['config','current-context']: print(open(os.environ['KUBECONFIG']).read())
if '--dry-run=client' in args: print('{"kind":"ConfigMap"}')
if args==['apply','-f','-']: sys.stdin.read()
''')
        self.stub('helm', '''import os,sys,json
with open(os.environ['CALL_LOG'],'a') as f: f.write(json.dumps({'tool':'helm','args':sys.argv[1:],'config':os.getenv('KUBECONFIG')})+'\\n')
if sys.argv[1]=='upgrade': sys.exit(int(os.getenv('HELM_UPGRADE_EXIT','0')))
''')

    def stub(self, name, source):
        p = self.bin / name
        p.write_text('#!/usr/bin/env python3\n' + source)
        p.chmod(0o755)

    def run_script(self, name, *args):
        return subprocess.run(['bash', str(self.root / 'scripts' / name), *args],
                              cwd=self.temp.name, env=self.env, text=True, capture_output=True)

    def node(self, *args):
        return subprocess.run(['node', str(self.root / 'scripts/team-token.mjs'), *args],
                              cwd=self.temp.name, env=self.env, text=True, capture_output=True)

    def calls(self):
        return [json.loads(v) for v in self.log.read_text().splitlines()] if self.log.exists() else []

    def prepare_team_smoke_responses(self, audience_status=403):
        # A recorded HTTP contract for the script runner, not a Gateway emulator.
        # Real JWTs are generated; no live auth or token-budget enforcement is claimed.
        result = self.node('init')
        self.assertEqual(result.returncode, 0, result.stderr)
        self.env['SMOKE_HTTP_STATUSES'] = json.dumps([
            200, 200, 401, 401, 401, 401, 401, audience_status,
            403, 403, 404, 200, 429, 429, 200, 200,
        ])
        self.stub('date', 'print(59)\n')
        self.stub('sleep', 'pass\n')
        self.stub('curl', r'''import base64,json,os,sys
from pathlib import Path
args=sys.argv[1:]
log=Path(os.environ['CALL_LOG'])
calls=[json.loads(line) for line in log.read_text().splitlines()] if log.exists() else []
index=sum(call['tool']=='curl' for call in calls)
code=json.loads(os.environ['SMOKE_HTTP_STATUSES'])[index]
token=next((arg.removeprefix('Authorization: Bearer ') for arg in args
            if arg.startswith('Authorization: Bearer ')), '')
claims={}
try:
 segment=token.split('.')[1]
 claims=json.loads(base64.urlsafe_b64decode(segment+'='*(-len(segment)%4)))
except (IndexError, ValueError):
 pass
alias=json.loads(args[args.index('-d')+1])['model']
with log.open('a') as f:
 f.write(json.dumps({'tool':'curl','code':code,'alias':alias,'aud':claims.get('aud')})+'\n')
if '-w' in args:
 print(code, end='')
elif '-f' in args and code>=400:
 sys.exit(22)
else:
 print(json.dumps({'model':'qwen2.5:0.5b','usage':{'total_tokens':16}}))
''')

    def test_team_smoke_accepts_envoy_audience_forbidden(self):
        self.prepare_team_smoke_responses()
        result = self.run_script('smoke-team-limits.sh')
        self.assertEqual(result.returncode, 0, result.stderr)
        calls = [call for call in self.calls() if call['tool'] == 'curl']
        self.assertEqual(len(calls), 16)
        self.assertEqual(calls[7]['aud'], 'wrong-audience')
        self.assertEqual(calls[7]['code'], 403)
        self.assertIn('[wrong-audience] team-a/qwen-stub: 403', result.stdout)
        self.assertEqual([call['code'] for call in calls[12:15]], [429, 429, 200])
        self.assertIn('JWT, team membership, shared budgets, isolation and minute renewal passed.',
                      result.stdout)

    def test_team_smoke_rejects_other_audience_statuses(self):
        for code in [200, 401, 500]:
            with self.subTest(audience_status=code):
                if self.log.exists():
                    self.log.unlink()
                self.prepare_team_smoke_responses(code)
                result = self.run_script('smoke-team-limits.sh')
                self.assertNotEqual(result.returncode, 0, result.stdout)
                self.assertIn(
                    f'[wrong-audience] Expected 403 for team-a/qwen-stub, got {code}',
                    result.stderr)
                calls = [call for call in self.calls() if call['tool'] == 'curl']
                self.assertEqual(len(calls), 8)
                self.assertEqual(calls[-1]['aud'], 'wrong-audience')
                self.assertNotIn('minute renewal passed.', result.stdout)

    def test_enable_is_relocatable_and_uses_only_guarded_kubeconfig(self):
        result = self.run_script('enable-team-limits.sh')
        self.assertEqual(result.returncode, 0, result.stderr)
        calls = self.calls()
        self.assertTrue(all(c['config'] == str(self.config) for c in calls))
        upgrade = next(c for c in calls if c['tool'] == 'helm' and c['args'][0] == 'upgrade')
        self.assertIn('v1.10.0', upgrade['args'])
        self.assertIn('--reuse-values', upgrade['args'])
        policy = next(c for c in calls if 'deploy/team-limits/team-identity.yaml' in c['args'])
        self.assertIn('deploy/team-limits/team-token-limits.yaml', policy['args'])
        secret = (self.build / 'team-limits/private.pem').read_bytes()
        self.assertEqual(self.run_script('enable-team-limits.sh').returncode, 0)
        self.assertEqual(secret, (self.build / 'team-limits/private.pem').read_bytes())
        self.assertFalse(any('private.pem' in str(c) for c in self.calls()))

    def test_wrong_context_blocks_all_extra_cluster_scripts_before_mutation(self):
        self.config.write_text('production')
        for name in ['enable-team-limits.sh', 'smoke-routing.sh', 'smoke-team-limits.sh']:
            result = self.run_script(name)
            self.assertNotEqual(result.returncode, 0)
            self.assertIn('expected kind-ai-workload-lab', result.stderr)
        self.assertTrue(all(c['args'] == ['config', 'current-context'] for c in self.calls()))
        self.assertFalse((self.build / 'team-limits').exists())

    def test_upgrade_failure_is_nonzero_and_enforcing_policies_are_not_applied(self):
        self.env['HELM_UPGRADE_EXIT'] = '44'
        result = self.run_script('enable-team-limits.sh')
        self.assertEqual(result.returncode, 44)
        self.assertFalse(any('deploy/team-limits/team-identity.yaml' in c['args'] for c in self.calls()))

    def test_schema_runner_propagates_failures_and_removes_only_its_temporary_files(self):
        self.stub('go', '''import os,sys,json
from pathlib import Path
p=Path(os.environ['EXTERNAL_CRD_DIRECTORY'])
assert p.is_dir() and len(list(p.glob('*.yaml')))==2
with open(os.environ['CALL_LOG'],'a') as f: f.write(json.dumps({'tool':'go','args':sys.argv[1:],'schema_dir':str(p)})+'\\n')
sys.exit(27)
''')
        result = self.run_script('test-integration.sh')
        self.assertEqual(result.returncode, 27, result.stderr)
        called = next(c for c in self.calls() if c['tool'] == 'go')
        self.assertFalse(Path(called['schema_dir']).exists())
        self.assertTrue(self.config.exists())
        self.assertFalse(any(c['tool'] == 'kubectl' for c in self.calls()))

    def test_gateway_helper_preserves_alias_and_explicit_authorization(self):
        self.stub('curl', "import sys,json\nprint(json.dumps(sys.argv[1:]))\n")
        self.env['TEAM_TOKEN'] = 'test-token'
        result = self.run_script('ask-gateway.sh', 'team-a/chat', '-f')
        self.assertEqual(result.returncode, 0, result.stderr)
        args = json.loads(result.stdout)
        self.assertIn('Authorization: Bearer test-token', args)
        self.assertEqual(json.loads(args[args.index('-d') + 1])['model'], 'team-a/chat')
        self.env.pop('TEAM_TOKEN')
        args = json.loads(self.run_script('ask-gateway.sh', 'team-a/chat').stdout)
        self.assertFalse(any(a.startswith('Authorization:') for a in args))

    def test_routing_failure_restores_primary_and_remains_nonzero(self):
        (self.root / 'scripts/wait-workload.sh').write_text('#!/bin/bash\nexit 0\n')
        self.stub('curl', "print('{\"model\":\"wrong\",\"choices\":[{\"message\":{\"content\":\"wrong\"}}]}')\n")
        self.stub('sleep', 'pass\n')
        result = self.run_script('smoke-routing.sh')
        self.assertNotEqual(result.returncode, 0)
        patches = [c for c in self.calls() if 'patch' in c['args']]
        self.assertTrue(patches)
        self.assertEqual(json.loads(patches[-1]['args'][-1]), {'spec': {'replicas': 1}})

    def test_real_rsa_tokens_jwks_expiry_and_private_key_exclusion(self):
        self.assertEqual(self.node('init').returncode, 0)
        private = self.build / 'team-limits/private.pem'
        self.assertEqual(private.stat().st_mode & 0o777, 0o600)
        jwks = json.loads((private.parent / 'jwks.json').read_text())
        self.assertEqual(len(jwks['keys']), 1)
        public = jwks['keys'][0]
        self.assertNotIn('d', public)
        self.assertEqual(public['alg'], 'RS256')
        pub_path = self.build / 'public.pem'
        # Import the published JWKS, then verify the signature with a separate OpenSSL process.
        exported = subprocess.run(['node', '--input-type=module', '-e',
            "import {createPublicKey} from 'node:crypto'; process.stdout.write(createPublicKey({key:JSON.parse(process.argv[1]),format:'jwk'}).export({format:'pem',type:'spki'}));", json.dumps(public)], capture_output=True, check=True)
        pub_path.write_bytes(exported.stdout)
        for team in ['team-a', 'team-b']:
            result = self.node('token', team)
            self.assertEqual(result.returncode, 0, result.stderr)
            header, payload, signature = result.stdout.strip().split('.')
            claims = json.loads(decode(payload))
            self.assertEqual(json.loads(decode(header))['kid'], public['kid'])
            self.assertEqual(claims['team'], team)
            self.assertEqual(claims['iss'], 'https://ai-platform.local')
            self.assertEqual(claims['aud'], 'ai-gateway')
            self.assertEqual(claims['exp'] - claims['iat'], 3600)
            (self.build / 'signature').write_bytes(decode(signature))
            (self.build / 'message').write_bytes(f'{header}.{payload}'.encode())
            verified = subprocess.run(['openssl', 'dgst', '-sha256', '-verify', str(pub_path),
                '-signature', str(self.build / 'signature'), str(self.build / 'message')], capture_output=True)
            self.assertEqual(verified.returncode, 0, verified.stderr)
        rejected = self.node('token', 'team-c')
        self.assertNotEqual(rejected.returncode, 0)
        self.assertEqual(rejected.stdout, '')
        subprocess.run(['git', 'init', '-q', str(self.root)], check=True)
        ignored = subprocess.run(['git', '-C', str(self.root), 'check-ignore', str(private), str(self.config)], capture_output=True, text=True)
        self.assertEqual(ignored.returncode, 0)
        self.assertEqual(len(ignored.stdout.splitlines()), 2)
