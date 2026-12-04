import { mkdir, readFile, rename, open, unlink, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { processOwnerAlive } from './process-owner.mjs';
import { productInput } from './model.mjs';

function parseRegistry(serialized) {
  const registry = JSON.parse(serialized);
  if (registry?.schemaVersion !== 1 || !Array.isArray(registry.products)) {
    throw new Error('Formato do cadastro incompatível.');
  }
  const ids = new Set();
  const identities = new Set();
  const counts = { amazon: 0, ml: 0 };
  for (const product of registry.products) {
    const validated = productInput(product, product);
    const identity = validated.store + ':' + validated.code;
    if (product.store !== validated.store || typeof product.id !== 'string' ||
        ids.has(product.id) || identities.has(identity) || ++counts[validated.store] > 10) {
      throw new Error('Cadastro persistido inválido.');
    }
    ids.add(product.id);
    identities.add(identity);
  }
  return registry;
}

async function readRegistry(path) {
  let serialized;
  try {
    serialized = await readFile(path, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return {};
    throw error;
  }
  try {
    return { registry: parseRegistry(serialized), serialized };
  } catch {
    return { corrupted: true };
  }
}

export async function writeAtomicJson(directory, filename, serialized) {
  const temporary = join(directory, `${filename}.tmp-${randomUUID()}`);
  try {
    const handle = await open(temporary, 'wx');
    try {
      await handle.writeFile(serialized, 'utf8');
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(temporary, join(directory, filename));
  } finally {
    await unlink(temporary).catch(error => { if (error.code !== 'ENOENT') throw error; });
  }
}

export async function loadRegistry(directory, { onRecovery = () => {} } = {}) {
  await mkdir(directory, { recursive: true });
  const path = join(directory, 'registry.json');
  const current = await readRegistry(path);
  if (current.registry) return current.registry;

  const backup = await readRegistry(join(directory, 'registry.bak.json'));
  if (current.corrupted) {
    await rename(path, join(directory, `registry.json.corrupted-${Date.now()}-${randomUUID()}`));
  }
  if (backup.registry) {
    await writeAtomicJson(directory, 'registry.json', backup.serialized);
    onRecovery();
    return backup.registry;
  }
  if (current.corrupted || backup.corrupted) onRecovery();
  return { schemaVersion: 1, products: [] };
}

export function registryWriter(directory) {
  let queue = Promise.resolve();
  return async (registry, { resetBackup = false } = {}) => {
    const serialized = JSON.stringify(registry, null, 2);
    const next = parseRegistry(serialized);
    const work = async () => {
      const current = await readRegistry(join(directory, 'registry.json'));
      const previous = current.registry ? current : await readRegistry(join(directory, 'registry.bak.json'));
      const backup = !resetBackup && previous.registry?.ownerUserId === next.ownerUserId
        ? previous.serialized ?? serialized : serialized;
      await writeAtomicJson(directory, 'registry.bak.json', backup);
      await writeAtomicJson(directory, 'registry.json', serialized);
    };
    const pending = queue.then(work);
    queue = pending.catch(() => {});
    return pending;
  };
}
export async function lockService(directory,{isAlive=processOwnerAlive}={}) {
  await mkdir(directory,{recursive:true});
  const path=join(directory,'service.lock');
  for(let attempt=0;attempt<2;attempt++) {
    try {
      const lock=await open(path,'wx');await lock.writeFile(String(process.pid));
      return async()=>{await lock.close();await unlink(path).catch(e=>{if(e.code!=='ENOENT')throw e;});};
    } catch(e) {
      if(e.code!=='EEXIST')throw e;
      const identity=await stat(path);
      const contents=await readFile(path,'utf8');
      const pid=Number(contents);
      if(!Number.isInteger(pid)||pid<=0)throw new Error('Lock inválido. Verifique se outra instância está aberta.');
      let alive;
      try {alive=isAlive(pid,identity.mtimeMs);}
      catch(error) {
        if(error.code!=='EPERM')throw error;
        throw new Error(`O Windows não permitiu verificar o processo ${pid} do Vigia. A trava do painel foi preservada.`,{cause:error});
      }
      if(alive)throw new Error('O painel já está aberto em outro processo.');
      const current=await stat(path);
      if(current.ino!==identity.ino||current.dev!==identity.dev||current.mtimeMs!==identity.mtimeMs||await readFile(path,'utf8')!==contents)
        throw new Error('A trava do painel mudou durante a conferência. Abra o painel novamente.');
      await unlink(path);
    }
  }
  throw new Error('Não foi possível reservar a instância do painel.');
}
