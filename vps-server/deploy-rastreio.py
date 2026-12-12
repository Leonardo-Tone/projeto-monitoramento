"""Adiciona as rotas do Rastreio ao Vigia já ativo. Execute com o usuário do serviço."""
from pathlib import Path
import json, os, re, shutil, subprocess, sys, tempfile, time, urllib.request

bundle = Path(__file__).resolve().parent
run = subprocess.check_output

def detect():
    matches = []
    for proc in Path('/proc').glob('[0-9]*'):
        try:
            if proc.stat().st_uid != os.getuid():
                continue
            node = (proc/'exe').resolve(strict=True)
            if node.name not in ('node','nodejs'):
                continue
            cwd = (proc/'cwd').resolve(strict=True)
            for arg in (proc/'cmdline').read_bytes().decode().split('\0'):
                if Path(arg).name != 'server.mjs':
                    continue
                root = (cwd/arg).resolve().parent
                if 'createVpsServer' not in (root/'server.mjs').read_text():
                    continue
                if not (root/'db.mjs').is_file() or 'allowed_emails' not in (root/'db.mjs').read_text():
                    continue
                groups = (proc/'cgroup').read_text()
                units = re.findall(r'/([^/\n]+\.service)(?=/|\n|$)',groups)
                if not units:
                    continue
                ctl = ['systemctl'] + (['--user'] if '/user.slice/' in groups else [])
                unit = units[-1]
                pid = run(ctl+['show',unit,'-p','MainPID','--value'],text=True).strip()
                if pid == proc.name:
                    matches.append((root,str(node),ctl,unit,proc))
        except (OSError,UnicodeError,subprocess.CalledProcessError):
            continue
    if len(matches) != 1:
        sys.exit('Esperado um Vigia Node/systemd do usuário atual. Detectados: '+str(len(matches))+'. Nenhuma alteração.')
    return matches[0]

def prepare(root):
    result = {'rastreio.mjs': (bundle/'rastreio.mjs').read_text()}
    for name, anchor, start in [('db.mjs','    raw: db,\n','    syncRastreio:'),
                                ('server.mjs','        const readReleaseManifest =',"        if (url.pathname.startsWith('/api/rastreio/'))")]:
        original = (root/name).read_text()
        ref = (bundle/name).read_text()
        header = ref.splitlines(True)[0]
        if name == 'db.mjs':
            snippet = next(line for line in ref.splitlines(True) if line.startswith(start))
        else:
            snippet = ref[ref.index(start):ref.index(anchor)]
        if header in original and snippet in original:
            result[name] = original
            continue
        if original.count(anchor) != 1 or 'rastreio.mjs' in original or start in original:
            sys.exit('Versão divergente em '+name+'. Nenhuma alteração.')
        replacement = anchor+snippet if name == 'db.mjs' else snippet+anchor
        result[name] = header+original.replace(anchor,replacement)
    if (root/'rastreio.mjs').exists() and (root/'rastreio.mjs').read_text()!=result['rastreio.mjs']:
        sys.exit('Módulo Rastreio divergente. Nenhuma alteração.')
    return result

def main():
    root,node,ctl,unit,proc = detect()
    files = prepare(root)
    if any((root/n).is_symlink() for n in files) or not os.access(root, os.W_OK):
        sys.exit('Diretório indisponível para atualização segura.')
    env = dict(item.split('=',1) for item in (proc/'environ').read_bytes().decode().split('\0') if '=' in item)
    port = env.get('PORT')
    if not port and (root/'.env').exists():
        m = re.search(r'(?m)^\s*PORT\s*=\s*["\x27]?(\d+)',(root/'.env').read_text())
        if m: port = m[1]
    url = 'http://127.0.0.1:'+str(int(port or 4400))+'/health'
    def healthy():
        try:
            with urllib.request.urlopen(url,timeout=2) as res:
                return json.load(res).get('ok') is True
        except (ValueError,OSError):
            return False
    if not healthy():
        sys.exit('O Vigia não respondeu em '+url+'. Nenhuma alteração.')
    if all((root/n).exists() and (root/n).read_text()==v for n,v in files.items()):
        print('Backend já atualizado.')
        return
    restart = ([] if '--user' in ctl or os.getuid()==0 else ['sudo'])+ctl+['restart',unit]
    print('Serviço:',unit,'Pasta:',root,flush=True)
    if restart[0]=='sudo': subprocess.check_call(['sudo','-v'])
    with tempfile.TemporaryDirectory(dir=root) as folder:
        stage = Path(folder)
        for src in root.glob('*.mjs'): shutil.copy2(src,stage/src.name)
        for n,v in files.items(): (stage/n).write_text(v)
        subprocess.check_call([node,'--input-type=module','-e',
            "import {createVpsServer} from './server.mjs'; const a=createVpsServer({dbPath:':memory:',adminEmails:[]}); if(typeof a.db.syncRastreio!=='function')throw Error(); await a.close()"],cwd=stage)
        backup = Path(tempfile.mkdtemp(prefix='vigia-backup-',dir=root.parent))
        for n in files:
            if (root/n).exists(): shutil.copy2(root/n,backup/n)
        print('Backup do código:',backup,flush=True)
        if run(ctl+['show',unit,'-p','MainPID','--value'],text=True).strip()!=proc.name:
            sys.exit('Serviço mudou durante a verificação.')
        try:
            for n in files: os.replace(stage/n,root/n)
            subprocess.check_call(restart)
            for _ in range(15):
                time.sleep(1)
                if healthy() and run(ctl+['is-active',unit],text=True).strip()=='active':
                    print('Vigia ativo. Backend do Rastreio instalado. Nenhum instalador publicado.')
                    return
            raise RuntimeError('Falha no /health')
        except BaseException:
            for n in reversed(list(files)):
                if (backup/n).exists(): shutil.copy2(backup/n,root/n)
                else: (root/n).unlink(missing_ok=True)
            subprocess.check_call(restart)
            raise

if __name__=='__main__': main()
