#!/usr/bin/env python3
"""Запуск из корня ai-refactor. Временная Grafana работает до Ctrl+C."""
import subprocess as sp, json, os, sys, pathlib, time, urllib.request as U, urllib.parse as P
import urllib.error, datetime, re, secrets, socket, contextlib, shutil, tempfile, math
from pathlib import Path
C='kind-ai-workload-lab'
E='envoy-gateway-system'
S='gateway.envoyproxy.io/owning-gateway-namespace=platform-system,gateway.envoyproxy.io/owning-gateway-name=ai-gateway'
key='ai-defense-'+secrets.token_hex(3)
out=Path('.build')/key
prom='http://127.0.0.1:19097'
url='http://127.0.0.1:18081'
os.environ['NO_PROXY']='localhost,127.0.0.1'
def run(*a,body=None):
 r=sp.run(a,input=body,text=True,stdout=sp.PIPE)
 if r.returncode:raise RuntimeError('Не выполнено: '+' '.join(a[:7]))
 return r.stdout.strip()
def k(ns,*args,body=None):
 return run('kubectl','--context',C,'-n',ns,*args,body=body)
def get(ns,*args):
 return json.loads(k(ns,'get',*args,'-o','json'))
def now():return datetime.datetime.now(datetime.timezone.utc).isoformat(timespec='milliseconds')
def one(url,timeout=10):return json.load(U.urlopen(url,timeout=timeout))
def query(q):
 return one(prom+'/api/v1/query?'+P.urlencode({'query':q}))['data']['result']
def vwrite(path,v):path.write_text(json.dumps(v,ensure_ascii=False,indent=2))
def dashboard():
 uid='aigw-class'
 ds={'type':'prometheus','uid':uid}
 panels=[]
 def panel(title,unit,qs,desc):
  idx=len(panels)
  panels.append({'id':idx+1,'title':title,'type':'timeseries','gridPos':{'x':12*(idx%2),'y':8*(idx//2),'w':12,'h':8},
   'datasource':ds,'description':desc,'interval':'3s',
   'targets':[{'refId':chr(65+i),'datasource':ds,'expr':q,'legendFormat':label,'range':True,'instant':False,'interval':'3s'} for i,(label,q) in enumerate(qs)],
   'fieldConfig':{'defaults':{'unit':unit,'min':0,'custom':{'lineWidth':2,'fillOpacity':9,'spanNulls':False}},'overrides':[]},
   'options':{'legend':{'displayMode':'list','placement':'bottom','showLegend':True},'tooltip':{'mode':'multi'}}})
 panel('Трафик через Envoy','reqps',[('Запросы/с','sum(rate(envoy_http_downstream_rq_total{job="envoy-gateway-pods"}[30s]))')],'Среднее за 30 с для HTTP-слушателей Envoy.')
 panel('Задержка p95','ms',[('Envoy','histogram_quantile(0.95,sum by(le)(rate(envoy_http_downstream_rq_time_bucket[30s])))'),('Отправка к модели','histogram_quantile(0.95,sum by(le)(rate(envoy_cluster_upstream_rq_time_bucket{envoy_cluster_name=~".*team-a.*"}[30s])))')],'Отдельно время запроса к прокси и время на upstream. Окно 30 с. При отсутствии запросов p95 не определён.')
 panel('Ответы по классам HTTP','reqps',[('{{envoy_response_code_class}}','sum by(envoy_response_code_class) (rate(envoy_http_downstream_rq_xx{envoy_response_code_class!=""}[30s]))'),('HTTP {{envoy_response_code}}','sum by(envoy_response_code) (rate(envoy_http_downstream_rq{envoy_response_code=~"429|5.."}[30s]))')],'4xx включают отказы по лимиту. 5xx показывают ошибки сервера или шлюза.')
 panel('Saturation · очередь перед upstream','short',[('Ждут соединения','sum(envoy_cluster_upstream_rq_pending_active{envoy_cluster_name=~".*team-a.*"})'),('Активные','sum(envoy_cluster_upstream_rq_active{envoy_cluster_name=~".*team-a.*"})')],'Текущая очередь запросов перед upstream, косвенный сигнал насыщения. Это не процент занятой памяти.')
 panel('Токены Qwen · накопительный счётчик','short',[('{{gen_ai_token_type}}','sum by(gen_ai_token_type) (gen_ai_client_token_usage_sum{gen_ai_backend="team-a/p5-qwen",gen_ai_token_type=~"input|output"})')],'Сравните значения до и после запросов. При перезапуске процесса счётчик сбрасывается.')
 panel('Куда Envoy направляет запросы','reqps',[('{{envoy_cluster_name}}','sum by(envoy_cluster_name)(rate(envoy_cluster_upstream_rq_total{envoy_cluster_name=~".*team-a.*"}[20s]))')],'Число запросов к upstream в секунду. Для идентификации модели сверяйте поле model и upstream_host в access-логе.')
 return {'uid':uid,'title':'ИИ-ассистенты / Envoy Gateway','timezone':'browser','schemaVersion':39,'panels':panels,'version':1,'time':{'from':'now-5m','to':'now'},'refresh':'5s','editable':True}
@contextlib.contextmanager
def pf(ns,resource,local,port):
 with socket.socket() as s:
  if s.connect_ex(('127.0.0.1',local))==0:raise RuntimeError('Порт занят: '+str(local))
 p=sp.Popen(['kubectl','--context',C,'-n',ns,'port-forward',resource,str(local)+':'+str(port),'--address=127.0.0.1'],stdout=sp.DEVNULL)
 try:
  for i in range(60):
   if p.poll() is not None:raise RuntimeError('port-forward не запустился')
   with socket.socket() as s:
    if s.connect_ex(('127.0.0.1',local))==0:break
   time.sleep(.25)
  else:raise RuntimeError('Не удалось открыть порт')
  yield
 finally:
  p.terminate()
  try:p.wait(4)
  except sp.TimeoutExpired:p.kill()
@contextlib.contextmanager
def grafana():
 ds={'apiVersion':1,'datasources':[{'name':'Prometheus','type':'prometheus','access':'proxy','url':'http://prometheus.monitoring.svc.cluster.local:9090','isDefault':True,'uid':'aigw-class','jsonData':{'timeInterval':'3s','httpMethod':'GET'}}]}
 prov={'apiVersion':1,'providers':[{'name':'AI','type':'file','options':{'path':'/tmp/ai-dashboards'}}]}
 data={'datasources.yaml':json.dumps(ds),'dashboards.yaml':json.dumps(prov),'dashboard.json':json.dumps(dashboard())}
 cm={'apiVersion':'v1','kind':'ConfigMap','metadata':{'name':key},'data':data}
 mounts=[{'name':'demo','mountPath':path,'subPath':file} for file,path in [('datasources.yaml','/etc/grafana/provisioning/datasources/demo.yaml'),('dashboards.yaml','/etc/grafana/provisioning/dashboards/demo.yaml'),('dashboard.json','/tmp/ai-dashboards/demo.json')]]
 env={'GF_AUTH_ANONYMOUS_ENABLED':'true','GF_AUTH_ANONYMOUS_ORG_ROLE':'Viewer','GF_SECURITY_DISABLE_INITIAL_ADMIN_CREATION':'true','GF_ANALYTICS_REPORTING_ENABLED':'false','GF_ANALYTICS_CHECK_FOR_UPDATES':'false','GF_USERS_DEFAULT_THEME':'light','GF_AUTH_DISABLE_LOGIN_FORM':'true','GF_PLUGINS_PREINSTALL_DISABLED':'true'}
 pod={'apiVersion':'v1','kind':'Pod','metadata':{'name':key},'spec':{'automountServiceAccountToken':False,'restartPolicy':'Never','volumes':[{'name':'demo','configMap':{'name':key}}],'containers':[{'name':'grafana','image':os.getenv('GRAFANA_IMAGE','grafana/grafana:12.4.2'),'volumeMounts':mounts,'env':[{'name':n,'value':v} for n,v in env.items()],'readinessProbe':{'httpGet':{'path':'/api/health','port':3000},'periodSeconds':3,'failureThreshold':60},'resources':{'requests':{'cpu':'50m','memory':'128Mi'},'limits':{'memory':'512Mi','cpu':'1'}}}]}}
 print('Временная Grafana в monitoring:',key,'(только для локального kind, просмотр без пароля, без Service).')
 print('Ручная очистка при обрыве: kubectl --context '+C+' -n monitoring delete pod/'+key+' configmap/'+key+' --ignore-not-found')
 made=[]
 try:
  for typ,ob in [('configmap',cm),('pod',pod)]:
   k('monitoring','create','-f','-',body=json.dumps(ob));made.insert(0,typ+'/'+key)
  k('monitoring','wait','--for=condition=Ready','pod/'+key,'--timeout=240s')
  with pf('monitoring','pod/'+key,13007,3000):
   one('http://127.0.0.1:13007/api/health')
   print('Grafana  http://127.0.0.1:13007/d/aigw-class/ai?from=now-5m&to=now&refresh=5s&theme=light&kiosk')
   yield
 finally:
  if made:sp.run(['kubectl','--context',C,'-n','monitoring','delete',*made,'--ignore-not-found','--wait=false'])
def ask(alias):
 token=run('node','scripts/team-token.mjs','token','team-b')
 req=U.Request(url+'/v1/chat/completions',data=json.dumps({'model':'team-a/'+alias,'messages':[{'role':'user','content':'Say hello.'}],'stream':False,'max_tokens':16}).encode(),headers={'Authorization':'Bearer '+token,'Content-Type':'application/json'})
 t=time.monotonic();rec={'utc':now(),'alias':alias}
 try:
  with U.urlopen(req,timeout=100) as resp:
   obj=json.load(resp);rec.update(code=resp.status,model=obj.get('model',''),usage={n:obj.get('usage',{}).get(n) for n in ('prompt_tokens','completion_tokens','total_tokens')},has_text=bool(obj.get('choices',[{}])[0].get('message',{}).get('content')))
 except urllib.error.HTTPError as ex:rec.update(code=ex.code)
 except Exception as ex:rec.update(code=0,error=type(ex).__name__)
 rec['ms']=round(1000*(time.monotonic()-t))
 print(rec['utc'][11:19],alias,rec['code'],rec.get('model',''),rec['ms'],'мс',rec.get('usage',{}).get('total_tokens','-'),'токенов',flush=True)
 with (out/'requests.jsonl').open('a') as f:f.write(json.dumps(rec)+'\n')
 return rec
def access():
 raw=k(E,'logs','pod/'+gw,'-c','envoy','--since=12m','--tail=1500')
 lines=[]
 for s in raw.splitlines():
  try:j=json.loads(s)
  except ValueError:continue
  if not isinstance(j,dict) or 'response_code' not in j:continue
  if '/v1/chat/completions' not in str(j.get('path',j.get('request_path','/v1/chat/completions'))):continue
  item={f:str(j[f])[:155] for f in ('start_time','response_code','response_flags','duration','route_name','upstream_host','upstream_cluster') if f in j}
  if str(j.get('response_code')).isdigit():item['class']=str(j['response_code'])[0]+'xx'
  lines.append(item)
 vwrite(out/'access.json',lines)
 print('Строк access-лога Envoy:',len(lines))
 for l in lines[-5:]:print(l.get('start_time',''),l['response_code'],l.get('upstream_host','-'),l.get('route_name','-'))
def stats(name):
 vals={}
 for i,p in enumerate(dashboard()['panels']):
  for t in p['targets']:
   try:vals[str(i+1)+t['refId']]=query(t['expr'])
   except Exception as e:print(p['title'],type(e).__name__)
 tok=vals.get('5A',[])
 print(name,'Qwen:',{x['metric'].get('gen_ai_token_type'):x['value'][1] for x in tok} or 'нет серии')
 vwrite(out/(name+'.json'),vals)
 return {x['metric'].get('gen_ai_token_type'):float(x['value'][1]) for x in tok}
def export():
 end=int(time.time())
 series={}
 for i,p in enumerate(dashboard()['panels']):
  for t in p['targets']:
   try:
    data=one(prom+'/api/v1/query_range?'+P.urlencode({'query':t['expr'],'start':max(start-30,end-720),'end':end,'step':3}))['data']['result']
    series[str(i+1)+t['refId']]=data
    print(p['title'],t['refId'],'рядов:',len(data))
   except Exception as e:print(p['title'],type(e).__name__)
 vwrite(out/'series.json',series)
 try:access()
 except Exception as e:print('Проверить контейнер envoy:',e)
 rows=[json.loads(s) for s in (out/'requests.jsonl').read_text().splitlines()] if (out/'requests.jsonl').exists() else []
 ok=[x for x in rows if x.get('code')==200 and x.get('has_text')]
 print('Запросы нагрузочного прогона с текстом:',len(ok),'из',len(rows))
 if ok:print('Клиентский p95, мс:',sorted(x['ms'] for x in ok)[math.ceil(.95*len(ok))-1])
 print('Архив результатов без JWT:',shutil.make_archive(str(out),'zip',out))
def test_suite(name):
 env=os.environ.copy()
 env.update(TEAM_TOKEN=run('node','scripts/team-token.mjs','token','team-b'),GATEWAY_URL=url)
 if name=='routing':
  for n in ('chat-main','chat-backup'):
   w=get('team-a','aiworkload',n)
   if w['spec']['replicas']!=1:raise RuntimeError('Для теста требуется по 1 реплике chat-main и chat-backup')
 with (out/(name+'.txt')).open('a') as f:
  with sp.Popen(['bash','scripts/smoke-'+name+'.sh'],env=env,stdout=sp.PIPE,stderr=sp.STDOUT,text=True) as proc:
   for line in proc.stdout:
    print(line.rstrip(),flush=True)
    if re.search(r'^(\[|Waiting |JWT,|aiworkload\.)|^\s*"(reason|status|model|generation)"',line):f.write(now()+' '+line)
   if proc.wait():raise RuntimeError('smoke-'+name+' завершился с ошибкой')
def ready(cmd,limit,desc):
 end=time.monotonic()+limit
 while time.monotonic()<end:
  try:
   if sp.run(cmd,stdout=sp.DEVNULL,stderr=sp.DEVNULL,timeout=7).returncode==0:return
  except sp.TimeoutExpired:pass
  time.sleep(2)
 raise RuntimeError(desc)
@contextlib.contextmanager
def local_process(port,cmd):
 with socket.socket() as s:
  if s.connect_ex(('127.0.0.1',port))==0:raise RuntimeError('Порт занят: '+str(port)+'. Закрой прежний процесс.')
 p=sp.Popen(cmd,stdout=sp.DEVNULL)
 try:
  for i in range(100):
   if p.poll() is not None:raise RuntimeError('Не запустился '+cmd[0])
   with socket.socket() as s:
    if s.connect_ex(('127.0.0.1',port))==0:break
   time.sleep(.2)
  else:raise RuntimeError('Нет ответа на порту '+str(port))
  yield
 finally:
  p.terminate()
  try:p.wait(4)
  except sp.TimeoutExpired:p.kill();p.wait()
@contextlib.contextmanager
def panel():
 if not Path('ui/node_modules').exists():
  print('Устанавливаю зависимости из ui/package-lock.json')
  sp.run(['npm','ci','--prefix','ui','--no-audit','--no-fund'],check=True)
 if not Path('ui/node_modules/vite/bin/vite.js').exists():raise RuntimeError('Нет Vite. Проверь npm ci --prefix ui')
 with local_process(8001,['kubectl','--context',C,'proxy','--address=127.0.0.1','--port=8001']):
  with local_process(3000,['node','ui/node_modules/vite/bin/vite.js','ui','--host','127.0.0.1','--port','3000','--strictPort']):
   print('Панель проекта  http://127.0.0.1:3000/ui/')
   yield

def launch():
 if not Path('scripts/ask-gateway.sh').is_file():
  root=Path.home()/'projects/ai-refactor'
  if not (root/'scripts/ask-gateway.sh').is_file():sys.exit('Перейди в каталог проекта и повтори запуск.')
  os.chdir(root)
 for prog in ['docker','kind','kubectl','node','jq','curl','bash']:
  if not shutil.which(prog):raise RuntimeError('В WSL отсутствует '+prog)
 if sp.run(['docker','info'],stdout=sp.DEVNULL,stderr=sp.DEVNULL).returncode:raise RuntimeError('Запусти Docker Desktop и проверь интеграцию WSL.')
 nodes=run('docker','ps','-a','--filter','label=io.x-k8s.kind.cluster=ai-workload-lab','--format','{{.Names}}').splitlines()
 if 'ai-workload-lab-control-plane' not in nodes:raise RuntimeError('Не найден существующий ai-workload-lab. Проверь kind get clusters и docker context show. Новый кластер автоматически не создаётся.')
 for name in nodes:
  if run('docker','inspect','--format','{{.State.Status}}',name) in ('exited','created'):
   print('Запускаю',name);run('docker','start',name)
 with tempfile.TemporaryDirectory(prefix='ai-lab-') as td:
  cfg=Path(td)/'kubeconfig'
  cfg.write_text(run('kind','get','kubeconfig','--name','ai-workload-lab')+'\n')
  cfg.chmod(0o600)
  os.environ['LAB_KUBECONFIG']=os.environ['KUBECONFIG']=str(cfg)
  if run('kubectl','config','current-context')!=C:raise RuntimeError('Неверный контекст kubeconfig')
  print('Ожидание Kubernetes API и приложений...')
  ready(['kubectl','--context',C,'get','--raw=/readyz'],150,'Kubernetes API не готов')
  k('team-a','wait','--for=condition=Ready','node','--all','--timeout=150s')
  for ns,dep in [('monitoring','prometheus'),('team-a','p5-qwen'),('platform-system','redis')]:
   k(ns,'rollout','status','deployment/'+dep,'--timeout=180s')
  k(E,'wait','--for=condition=Ready','pod','-l',S,'--timeout=180s')
  demo()

def demo():
 global gw,start
 if not Path('scripts/ask-gateway.sh').is_file():sys.exit('Перейди в ~/projects/ai-refactor')
 for prog in ['kubectl','node','jq','curl','bash']:
  if not shutil.which(prog):sys.exit('Нужен '+prog)
 cfgs=[os.getenv('LAB_KUBECONFIG'),os.getenv('KUBECONFIG'),'.build/kubeconfig',str(Path.home()/'.kube/config')]
 for cfg in filter(None,cfgs):
  if not Path(cfg).is_file():continue
  if sp.run(['kubectl','--kubeconfig',cfg,'config','current-context'],capture_output=True,text=True).stdout.strip()==C:
   os.environ['LAB_KUBECONFIG']=os.environ['KUBECONFIG']=str(Path(cfg).resolve());break
 else:sys.exit('Для текущего проекта нужен kubeconfig с активным контекстом '+C+'. В корне проекта: mkdir -p .build && kind get kubeconfig --name ai-workload-lab > .build/defense.config && export LAB_KUBECONFIG="$PWD/.build/defense.config"')
 if not (Path(os.getenv('TEAM_KEYS_DIR','.build/team-limits'))/'private.pem').is_file():sys.exit('Нет приватного ключа в .build/team-limits. Укажи TEAM_KEYS_DIR с исходным ключом стенда. Не присылай ключ.')
 out.mkdir(parents=True,exist_ok=False)
 print('Контекст',C,'папка результатов',out)
 print(k('team-a','get','aiworkload,aipublication'))
 svcs=get('team-a','svc')['items'];vwrite(out/'services.json',{j['metadata']['name']:[j['spec'].get('clusterIP'),j['spec']['ports'][0]['port']] for j in svcs if j['spec'].get('ports')})
 gw=next(z['metadata']['name'] for z in get(E,'pods','-l',S)['items'] if not z['metadata'].get('deletionTimestamp') and any(c['type']=='Ready' and c['status']=='True' for c in z['status'].get('conditions',[])))
 start=int(time.time())
 vwrite(out/'grafana.json',dashboard())
 with contextlib.ExitStack() as stack:
  service=next(j for j in get(E,'svc','-l',S)['items'] if any(p['port']==80 for p in j['spec']['ports']))
  stack.enter_context(pf(E,'svc/'+service['metadata']['name'],18081,80))
  stack.enter_context(pf('monitoring','svc/prometheus',19097,9090))
  print('Готовность источников Envoy:',[x['value'][1] for x in query('up{job="envoy-gateway-pods"}')])
  names=one(prom+'/api/v1/label/__name__/values')['data']
  vwrite(out/'metric-names.json',[n for n in names if n.startswith(('envoy_http_downstream_rq','envoy_cluster_upstream_rq','gen_ai_'))])
  print('Проверка модели через Gateway')
  first=ask('p5-qwen')
  if not first.get('has_text'):sys.exit('Нет текста от Qwen. Проверь код и готовность публикации. JWT и ключи не присылай.')
  time.sleep(7);stats('warmup')
  if '--check' in sys.argv:export();return
  print('Prometheus  http://127.0.0.1:19097/  |  Шлюз  http://127.0.0.1:18081')
  if '--no-ui' not in sys.argv:
   try:stack.enter_context(panel())
   except Exception as err:print('Панель не запустилась:',err)
  if '--no-grafana' not in sys.argv:
   try:stack.enter_context(grafana())
   except Exception as err:print('Grafana не запустилась:',err)
  print('Нагрузка: 12 последовательных запросов к Qwen. 1 = нагрузка, 2 = резерв (1→0→1), 3 = бюджеты, 4 = сохранить, q = выход.')
  while True:
   choice=input('Выбор [1/2/3/4/q]: ').strip()
   if choice=='q':break
   try:
    if choice=='1':
     before=stats('before')
     for i in range(12):
      rec=ask('p5-qwen')
      if rec['code']!=200:print('Прерываю серию. При 429 дождись следующей минуты.');break
      time.sleep(1 if i<4 else .3)
     time.sleep(8)
     after=stats('after')
     print('Рост input и output подтверждён:',all(t in before and after.get(t,-1)>before[t] for t in ['input','output']))
    elif choice=='2':test_suite('routing');time.sleep(6)
    elif choice=='3':test_suite('team-limits');time.sleep(6)
    elif choice!='4':continue
    export()
   except Exception as ex:print('Ошибка:',ex)
if __name__=='__main__':
 try:launch()
 except (KeyboardInterrupt,EOFError):print('Остановка.')
 except Exception as e:sys.exit('Ошибка стенда: '+str(e))

