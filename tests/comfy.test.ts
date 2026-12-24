import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { nombreSeguro } from '../src/core/biblioteca.ts';
import { detectarComfy } from '../src/core/comfy.ts';
import { generar } from '../src/core/generar.ts';

// ComfyUI simulado: basta la API HTTP, porque el WebSocket solo informa del avance.
type Modo = 'bien' | 'oom' | 'rechazo' | 'eterno' | 'muere' | 'truncado';
let servidor: Server;
let dir: string;
let peticiones: { ruta: string; cuerpo: string }[];
let modo: Modo;
let promptId: string | undefined;
let encolado: () => void;

const glb = Buffer.alloc(20);
glb.write('glTF', 0, 'latin1');
glb.writeUInt32LE(2, 4);
glb.writeUInt32LE(20, 8);

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'miniaturas-'));
  await writeFile(join(dir, 'Élfa.png'), Buffer.from('89504e470d0a1a0a00', 'hex'));
  peticiones = [];
  promptId = undefined;
  encolado = () => {};
  servidor = createServer(async (req, res) => {
    const trozos: Buffer[] = [];
    for await (const t of req) trozos.push(t as Buffer);
    const cuerpo = Buffer.concat(trozos).toString('latin1');
    const ruta = req.url!;
    peticiones.push({ ruta, cuerpo });
    const json = (d: unknown, estado = 200) => res.writeHead(estado, { 'content-type': 'application/json' }).end(JSON.stringify(d));
    if (ruta === '/system_stats') return json({ system: { comfyui_version: '0.50.0' }, devices: [] });
    if (ruta === '/upload/image') return json({ name: 'a.png', subfolder: 'miniaturas', type: 'input' });
    if (ruta === '/prompt') {
      if (modo === 'rechazo') {
        return json({ error: { message: 'Prompt outputs failed validation' }, node_errors: { '319': { class_type: 'UNETLoader', errors: [{ message: 'Value not in list', details: 'unet_name: pixal3d' }] } } }, 400);
      }
      promptId = JSON.parse(cuerpo).prompt_id;
      json({ prompt_id: promptId });
      encolado();
      if (modo === 'muere') {
        servidor.close();
        servidor.closeAllConnections();
      }
      return;
    }
    if (ruta === '/queue' && req.method === 'POST') {
      promptId = undefined;
      return json({});
    }
    if (ruta === '/queue') return json({ queue_running: modo === 'eterno' && promptId ? [[0, promptId]] : [], queue_pending: [] });
    if (ruta.startsWith('/history/')) {
      if (modo === 'eterno') return json({});
      const messages = modo === 'oom' ? [['execution_error', { node_id: '23', exception_type: 'torch.OutOfMemoryError', exception_message: 'Allocation on device' }]] : [];
      return json({ [promptId!]: { status: { status_str: modo === 'oom' ? 'error' : 'success', messages }, outputs: { '322': { '3d': [{ filename: 'x.glb', subfolder: 'miniaturas', type: 'output' }], camera_info: [null] } } } });
    }
    if (ruta.startsWith('/view')) return void res.end(modo === 'truncado' ? glb.subarray(0, 15) : glb);
    if (ruta === '/interrupt') return json({});
    res.writeHead(404).end();
  });
  await new Promise<void>((ok) => servidor.listen(0, '127.0.0.1', ok));
});

afterEach(async () => {
  servidor.closeAllConnections();
  servidor.close();
  await rm(dir, { recursive: true, force: true });
});

const lanzar = async (m: Modo, senal?: AbortSignal) => {
  modo = m;
  const comfy = await detectarComfy((servidor.address() as AddressInfo).port);
  return generar({ imagen: join(dir, 'Élfa.png'), modelo: 'trellis2', rutaWorkflow: 'workflows/imagen-a-3d.json', carpetaPersonajes: join(dir, 'salida'), comfy, senal });
};
const carpetas = () => readdir(join(dir, 'salida')).catch(() => []);

it('guarda el GLB idéntico y no pisa un personaje existente', async () => {
  const r = await lanzar('bien');
  expect(await readFile(r.glb)).toEqual(glb);
  expect((await readdir(r.carpeta)).sort()).toEqual(['imagen.png', 'original.glb', 'personaje.json']);
  await lanzar('bien');
  expect((await carpetas()).sort()).toEqual(['Élfa', 'Élfa-2']);
});

it('explica la falta de VRAM y no deja carpetas a medias', async () => {
  await expect(lanzar('oom')).rejects.toMatchObject({ codigo: 'SIN_VRAM' });
  expect(await carpetas()).toEqual([]);
});

it('muestra qué nodo rechazó ComfyUI', async () => {
  await expect(lanzar('rechazo')).rejects.toMatchObject({ codigo: 'COMFY_RECHAZO', detalle: expect.stringContaining('unet_name') });
});

it('cancela solo su propio trabajo', async () => {
  const control = new AbortController();
  let id: string | undefined;
  encolado = () => {
    id = promptId;
    setTimeout(() => control.abort(), 50);
  };
  await expect(lanzar('eterno', control.signal)).rejects.toMatchObject({ codigo: 'CANCELADO' });
  const cuerpos = peticiones.filter((p) => p.cuerpo && ['/queue', '/interrupt'].includes(p.ruta)).map((p) => JSON.parse(p.cuerpo));
  expect(cuerpos).toEqual([{ delete: [id] }, { prompt_id: id }]);
});

it('detecta que ComfyUI se cerró a mitad', async () => {
  await expect(lanzar('muere')).rejects.toMatchObject({ codigo: 'COMFY_CERRADO', message: expect.stringContaining('durante la generación') });
}, 15_000);

it('rechaza un GLB truncado y borra la carpeta', async () => {
  await expect(lanzar('truncado')).rejects.toMatchObject({ codigo: 'GLB_INVALIDO' });
  expect(await carpetas()).toEqual([]);
});

it('limpia nombres que Windows no admite', () => {
  expect(nombreSeguro('a:b?')).toBe('a b');
  expect(nombreSeguro('con')).toBe('_con');
  expect(nombreSeguro('...')).toBe('personaje');
});
