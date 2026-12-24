import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { setTimeout as esperar } from 'node:timers/promises';
import { promisify } from 'node:util';
import { ErrorApp } from './errores.ts';
import type { Workflow } from './workflow.ts';

export interface InfoComfy {
  puerto: number;
  version: string;
  gpu: string | undefined;
}

export type EventoComfy =
  | { tipo: 'espera'; delante: number }
  | { tipo: 'nodo'; id: string }
  | { tipo: 'paso'; id: string; valor: number; max: number };

export interface ArchivoComfy {
  filename: string;
  subfolder: string;
  type: string;
}

interface EntradaHistorial {
  outputs: Record<string, Record<string, unknown>>;
  status?: { status_str?: string; completed?: boolean; messages?: [string, Record<string, any>][] };
}

const PUERTOS_HABITUALES = [8188, 8000];
const url = (puerto: number, ruta: string) => `http://127.0.0.1:${puerto}${ruta}`;

const cerrado = () =>
  new ErrorApp('COMFY_CERRADO', 'ComfyUI no responde. Abre Comfy Desktop, espera a que termine de cargar y vuelve a intentarlo.');

async function sondear(puerto: number, ms: number): Promise<InfoComfy | undefined> {
  try {
    const r = await fetch(url(puerto, '/system_stats'), { signal: AbortSignal.timeout(ms) });
    const d = (await r.json()) as any;
    const version = d?.system?.comfyui_version;
    if (typeof version !== 'string') return undefined;
    const gpu = d.devices?.[0]?.name;
    return { puerto, version, gpu: typeof gpu === 'string' ? gpu.replace(/^cuda:\d+\s*/, '').replace(/\s*:\s*\w+$/, '') : undefined };
  } catch {
    return undefined;
  }
}

async function puertosLocalesAbiertos(): Promise<number[]> {
  try {
    const { stdout } = await promisify(execFile)('netstat', ['-ano', '-p', 'TCP']);
    // La fila de un puerto a la escucha tiene remoto 0.0.0.0:0; así no depende del idioma de Windows.
    const filas = stdout.matchAll(/TCP\s+(?:127\.0\.0\.1|0\.0\.0\.0):(\d+)\s+0\.0\.0\.0:0\s/g);
    return [...new Set([...filas].map((m) => Number(m[1])))].filter((p) => p >= 1024);
  } catch {
    return [];
  }
}

/** Con un puerto fijado solo prueba ese; si no, prueba los habituales y luego los demás abiertos. */
export async function detectarComfy(fijado?: number): Promise<InfoComfy> {
  if (fijado !== undefined) {
    const info = await sondear(fijado, 5000);
    if (info) return info;
    throw new ErrorApp(
      'COMFY_CERRADO',
      `ComfyUI no responde en el puerto ${fijado}. Comprueba que Comfy Desktop esté abierto, o quita el puerto configurado para detectarlo automáticamente.`,
    );
  }
  for (const p of PUERTOS_HABITUALES) {
    const info = await sondear(p, 3000);
    if (info) return info;
  }
  const resto = (await puertosLocalesAbiertos()).filter((p) => !PUERTOS_HABITUALES.includes(p));
  const info = (await Promise.all(resto.map((p) => sondear(p, 1500)))).find(Boolean);
  if (info) return info;
  throw cerrado();
}

export function esSinMemoria(tipo: string, mensaje: string): 'SIN_VRAM' | 'SIN_RAM' | undefined {
  if (/OutOfMemory|OOM/i.test(tipo) || /(CUDA|GPU|allocation).*out of memory|out of memory on your GPU/is.test(mensaje)) return 'SIN_VRAM';
  if (/MemoryError/.test(tipo) || /not enough memory|DefaultCPUAllocator/i.test(mensaje)) return 'SIN_RAM';
  return undefined;
}

function errorDeEjecucion(d: Record<string, any>, wf: Workflow): ErrorApp {
  const tipo = String(d.exception_type ?? '');
  const mensaje = String(d.exception_message ?? '').trim();
  const nodo = wf[String(d.node_id)]?._meta?.title ?? d.node_type ?? 'desconocido';
  const detalle = `${tipo}: ${mensaje}`;
  const memoria = esSinMemoria(tipo, mensaje);
  if (memoria === 'SIN_VRAM') {
    return new ErrorApp(
      memoria,
      `La tarjeta gráfica se quedó sin memoria (VRAM) en "${nodo}". Cierra juegos, Blender y otros programas que usen la GPU y vuelve a intentarlo. Si se repite, reinicia ComfyUI.`,
      detalle,
    );
  }
  if (memoria === 'SIN_RAM') {
    return new ErrorApp(memoria, `El equipo se quedó sin memoria RAM en "${nodo}". Cierra otros programas y vuelve a intentarlo.`, detalle);
  }
  return new ErrorApp('COMFY_FALLO', `ComfyUI falló en el nodo "${nodo}".`, detalle);
}

function errorDeValidacion(cuerpo: any, wf: Workflow): ErrorApp {
  const lineas: string[] = [];
  for (const [id, info] of Object.entries<any>(cuerpo?.node_errors ?? {})) {
    for (const e of info.errors ?? []) {
      lineas.push(`${wf[id]?._meta?.title ?? info.class_type} (nodo ${id}): ${e.message}. ${e.details ?? ''}`.trim());
    }
  }
  if (cuerpo?.error?.message) lineas.unshift(`${cuerpo.error.message} ${cuerpo.error.details ?? ''}`.trim());
  return new ErrorApp(
    'COMFY_RECHAZO',
    'ComfyUI rechazó el workflow. Suele faltar un modelo o un nodo: ábrelo en ComfyUI para comprobarlo.',
    lineas.join('\n') || undefined,
  );
}

export class ClienteComfy {
  readonly puerto: number;

  constructor(puerto: number) {
    this.puerto = puerto;
  }

  private async pedir(ruta: string, init: RequestInit = {}, ms = 30_000): Promise<Response> {
    try {
      return await fetch(url(this.puerto, ruta), { ...init, signal: AbortSignal.timeout(ms) });
    } catch (e) {
      const err = cerrado();
      err.cause = e;
      throw err;
    }
  }

  private async json(ruta: string, init?: RequestInit): Promise<any> {
    const r = await this.pedir(ruta, init);
    if (!r.ok) throw new ErrorApp('COMFY_FALLO', `ComfyUI respondió con el error ${r.status} en ${ruta}.`);
    return r.json();
  }

  private publicar(ruta: string, cuerpo: unknown): Promise<Response> {
    return this.pedir(ruta, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(cuerpo) });
  }

  /** Sube la imagen y devuelve el valor que espera el nodo LoadImage. */
  async subirImagen(datos: Uint8Array<ArrayBuffer>, nombre: string): Promise<string> {
    const form = new FormData();
    form.set('image', new Blob([datos]), nombre);
    form.set('subfolder', 'miniaturas');
    form.set('type', 'input');
    const r = await this.pedir('/upload/image', { method: 'POST', body: form }, 120_000);
    if (!r.ok) throw new ErrorApp('COMFY_FALLO', `ComfyUI no aceptó la imagen (error ${r.status}).`);
    const d = (await r.json()) as { name: string; subfolder: string };
    return d.subfolder ? `${d.subfolder}/${d.name}` : d.name;
  }

  /** Ejecuta el workflow hasta el nodo de salida y devuelve los archivos que guardó. */
  async ejecutar(
    wf: Workflow,
    salida: string,
    op: { alAvanzar?: (e: EventoComfy) => void; senal?: AbortSignal } = {},
  ): Promise<ArchivoComfy[]> {
    const avisar = op.alAvanzar ?? (() => {});
    const cliente = randomUUID();
    const promptId = randomUUID();
    if (op.senal?.aborted) throw new ErrorApp('CANCELADO', 'Generación cancelada.');

    // El WebSocket solo informa del avance. El resultado se lee del historial, así un corte no lo pierde.
    let ws: WebSocket | undefined;
    const conectar = () => {
      const s = new WebSocket(`ws://127.0.0.1:${this.puerto}/ws?clientId=${cliente}`);
      s.binaryType = 'arraybuffer';
      s.onmessage = (m) => {
        if (typeof m.data === 'string') this.interpretar(m.data, promptId, avisar);
      };
      s.onerror = () => {};
      ws = s;
      return new Promise<void>((ok) => {
        s.addEventListener('open', () => ok(), { once: true });
        s.addEventListener('close', () => ok(), { once: true });
        s.addEventListener('error', () => ok(), { once: true });
      });
    };

    try {
      await Promise.race([conectar(), esperar(5000)]);
      const r = await this.publicar('/prompt', {
        prompt: wf,
        prompt_id: promptId,
        client_id: cliente,
        partial_execution_targets: [salida],
      });
      if (!r.ok) throw errorDeValidacion(await r.json().catch(() => undefined), wf);

      let cancelando = false;
      let fallos = 0;
      let ausencias = 0;
      let delanteAnterior = -1;
      for (;;) {
        if (op.senal?.aborted && !cancelando) {
          cancelando = true;
          // Primero se saca de la cola y luego se interrumpe, por si acaba de empezar.
          await this.publicar('/queue', { delete: [promptId] });
          await this.publicar('/interrupt', { prompt_id: promptId });
        }
        try {
          const cola = await this.json('/queue');
          const entrada = (await this.json(`/history/${promptId}`))[promptId] as EntradaHistorial | undefined;
          fallos = 0;
          if (entrada) return this.resolver(entrada, wf, salida, cancelando);

          const corriendo = cola.queue_running.some((q: any[]) => q[1] === promptId);
          const pendiente = cola.queue_pending.find((q: any[]) => q[1] === promptId);
          if (corriendo || pendiente) ausencias = 0;
          else if (cancelando) throw new ErrorApp('CANCELADO', 'Generación cancelada.');
          // Entre la cola y el historial hay un instante en que no aparece en ninguno.
          else if (++ausencias >= 5) {
            throw new ErrorApp('COMFY_FALLO', 'El trabajo desapareció de la cola de ComfyUI. Puede que alguien vaciara la cola o que ComfyUI se reiniciara.');
          }
          if (pendiente) {
            const delante = cola.queue_running.length + cola.queue_pending.filter((q: any[]) => q[0] < pendiente[0]).length;
            if (delante !== delanteAnterior) avisar({ tipo: 'espera', delante });
            delanteAnterior = delante;
          }
          if (ws?.readyState === WebSocket.CLOSED) void conectar();
        } catch (e) {
          if (!(e instanceof ErrorApp) || e.codigo !== 'COMFY_CERRADO') throw e;
          // Con la GPU a tope puede tardar en contestar: solo cuenta si rechaza la conexión.
          const lento = (e.cause as Error | undefined)?.name === 'TimeoutError';
          if (!lento && ++fallos >= 3) {
            throw new ErrorApp(
              'COMFY_CERRADO',
              'ComfyUI se cerró durante la generación. Si no lo cerraste tú, puede haberse quedado sin memoria. Ábrelo y vuelve a intentarlo.',
            );
          }
        }
        // La cancelación despierta la espera; después se sigue consultando a ritmo normal.
        await esperar(1000, undefined, cancelando ? {} : { signal: op.senal }).catch(() => {});
      }
    } finally {
      if (ws) {
        ws.onmessage = null;
        ws.close();
      }
    }
  }

  private interpretar(texto: string, promptId: string, avisar: (e: EventoComfy) => void): void {
    let m: { type?: string; data?: any };
    try {
      m = JSON.parse(texto);
    } catch {
      return;
    }
    if (m.data?.prompt_id !== promptId) return;
    if (m.type === 'executing' && m.data.node) avisar({ tipo: 'nodo', id: String(m.data.node) });
    if (m.type === 'progress_state') {
      for (const n of Object.values<any>(m.data.nodes ?? {})) {
        if (n.state === 'running' && n.max > 1) {
          avisar({ tipo: 'paso', id: String(n.real_node_id ?? n.node_id), valor: n.value, max: n.max });
        }
      }
    }
  }

  private resolver(entrada: EntradaHistorial, wf: Workflow, salida: string, cancelando: boolean): ArchivoComfy[] {
    const mensajes = entrada.status?.messages ?? [];
    const error = mensajes.find(([t]) => t === 'execution_error');
    if (cancelando) throw new ErrorApp('CANCELADO', 'Generación cancelada.');
    if (mensajes.some(([t]) => t === 'execution_interrupted')) {
      throw new ErrorApp('CANCELADO', 'La generación se canceló desde ComfyUI.');
    }
    if (error) throw errorDeEjecucion(error[1], wf);
    if (entrada.status?.status_str === 'error') {
      throw new ErrorApp('COMFY_FALLO', 'ComfyUI falló sin dar detalles. Revisa su consola.');
    }
    const archivos = (Object.values(entrada.outputs[salida] ?? {}).flat() as any[]).filter(
      (a): a is ArchivoComfy => typeof a?.filename === 'string' && /\.glb$/i.test(a.filename),
    );
    if (archivos.length === 0) throw new ErrorApp('GLB_INVALIDO', 'ComfyUI terminó, pero no guardó ningún GLB.');
    return archivos;
  }

  async descargar(a: ArchivoComfy, destino: string): Promise<void> {
    const q = new URLSearchParams({ filename: a.filename, subfolder: a.subfolder, type: a.type });
    const r = await this.pedir(`/view?${q}`, {}, 300_000);
    if (!r.ok || !r.body) throw new ErrorApp('COMFY_FALLO', `No pude descargar el GLB de ComfyUI (error ${r.status}).`);
    await pipeline(Readable.fromWeb(r.body as any), createWriteStream(destino, { flags: 'wx' }));
  }
}
