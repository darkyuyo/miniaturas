import { randomUUID } from 'node:crypto';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { app, BrowserWindow, dialog, ipcMain, net, protocol, shell } from 'electron';
import { avisosDe, buscarBlender, crearStl, esImprimible, leerCambio, listarVersiones, validarOpciones } from '../core/blender.ts';
import { buscarClaude, pedirCambio, type Peticion } from '../core/claude.ts';
import { Cola } from '../core/cola.ts';
import { detectarComfy } from '../core/comfy.ts';
import { carpetaPorDefecto, guardarConfig, leerConfig, type Config } from '../core/config.ts';
import { ErrorApp } from '../core/errores.ts';
import { generar } from '../core/generar.ts';
import { exportar, listarPersonajes, rutaDe } from '../core/historial.ts';
import { revisarScript } from '../core/revision.ts';
import type { Modelo } from '../core/workflow.ts';
import type { Ajustes, Canales, EstadoStl, PropuestaVista, Respuesta } from '../preload/api.ts';

const aqui = fileURLToPath(new URL('.', import.meta.url));
const paginaLocal = pathToFileURL(join(aqui, '../renderer/index.html')).href;
const paginaDev = app.isPackaged ? undefined : process.env.ELECTRON_RENDERER_URL;

let ventana: BrowserWindow | undefined;
let cierreConfirmado = false;

// La interfaz pide los archivos por nombre de personaje; nunca recibe acceso al disco.
protocol.registerSchemesAsPrivileged([
  { scheme: 'mini', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true } },
]);

const raiz = async (c?: Config) => resolve((c ?? (await leerConfig())).carpetaPersonajes ?? (await carpetaPorDefecto()));

const cola = new Cola(
  async ({ imagen, modelo }, alAvanzar, senal) => {
    const config = await leerConfig();
    const comfy = await detectarComfy(config.puertoComfy);
    return generar({
      imagen,
      modelo,
      rutaWorkflow: recurso('workflows', 'imagen-a-3d.json'),
      carpetaPersonajes: await raiz(config),
      comfy,
      alAvanzar,
      senal,
    });
  },
  (estado) => {
    if (!ventana || ventana.isDestroyed()) return;
    ventana.webContents.send('cola:cambio', estado);
    const t = estado.trabajos.find((x) => x.estado === 'generando' || x.estado === 'cancelando');
    // Barra en el icono de la barra de tareas: 2 es "ocupado, sin porcentaje".
    ventana.setProgressBar(t ? (t.paso ? t.paso.valor / t.paso.max : 2) : -1);
  },
);

/** Archivos que la app lleva consigo. Blender no puede leer dentro del paquete, así que van sueltos. */
const recurso = (...partes: string[]) => join(app.isPackaged ? process.resourcesPath : app.getAppPath(), ...partes);

const propuestas = new Map<string, { carpeta: string; peticion: string; resumen: string; script: string }>();
let peticion: AbortController | undefined;

function guardarPropuesta(p: { carpeta: string; peticion: string; resumen: string; script: string }): PropuestaVista {
  const id = randomUUID();
  propuestas.set(id, p);
  return { id, peticion: p.peticion, resumen: p.resumen, script: p.script, sospechas: revisarScript(p.script) };
}

const buscarPropuesta = (id: string, carpeta: string) => {
  const p = propuestas.get(id);
  if (!p || p.carpeta !== carpeta) throw new ErrorApp('CONFIG_INVALIDA', 'Ese cambio ya no está disponible. Vuelve a pedirlo.');
  return p;
};

let stl: (EstadoStl & { control: AbortController; fin: Promise<unknown> }) | undefined;

const estadoStl = (): EstadoStl | undefined => stl && { carpeta: stl.carpeta, etapa: stl.etapa, inicio: stl.inicio };

function avisarStl(): void {
  if (ventana && !ventana.isDestroyed()) ventana.webContents.send('stl:cambio', estadoStl());
}

const crear: Canales['stl:crear'] extends (...a: infer A) => infer R ? (...a: A) => Promise<R> : never = async (carpeta, opciones, idPropuesta) => {
  // Se ejecuta el texto guardado aquí, el mismo que se mostró.
  const cambio = idPropuesta === undefined ? undefined : buscarPropuesta(idPropuesta, carpeta);
  if (stl) throw new ErrorApp('BLENDER_FALLO', 'Ya se está creando un STL. Espera a que termine o cancélalo.');
  const control = new AbortController();
  const tarea = (async () => {
    const config = await leerConfig();
    return crearStl({
      raiz: await raiz(config),
      carpeta,
      opciones,
      ...(cambio ? { cambio } : {}),
      blender: await buscarBlender(config.rutaBlender),
      script: recurso('blender', 'crear_stl.py'),
      senal: control.signal,
      alAvanzar: (etapa) => {
        if (!stl || control.signal.aborted) return;
        stl.etapa = etapa;
        avisarStl();
      },
    });
  })();
  stl = { carpeta, etapa: 'Abriendo Blender', inicio: Date.now(), control, fin: tarea.catch(() => {}) };
  avisarStl();
  try {
    return await tarea;
  } catch (e) {
    if (e instanceof ErrorApp && e.codigo === 'CANCELADO') return undefined;
    throw e;
  } finally {
    stl = undefined;
    avisarStl();
  }
};

function validarModelo(m: unknown): Modelo {
  if (m !== 'pixal3d' && m !== 'trellis2') throw new ErrorApp('CONFIG_INVALIDA', 'El modelo no existe.');
  return m;
}

const ajustes = async (): Promise<Ajustes> => ({ config: await leerConfig(), carpetaPorDefecto: await carpetaPorDefecto() });

const acciones: { [C in keyof Canales]: (...a: Parameters<Canales[C]>) => ReturnType<Canales[C]> | Promise<ReturnType<Canales[C]>> } = {
  'cola:estado': () => cola.estado(),
  'cola:elegir': async (modelo) => {
    validarModelo(modelo);
    const r = await dialog.showOpenDialog(ventana!, {
      title: 'Elegir imágenes',
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'Imágenes', extensions: ['png', 'jpg', 'jpeg', 'webp'] }],
    });
    if (!r.canceled) cola.agregar(r.filePaths, modelo);
  },
  'cola:agregar': (rutas, modelo) => {
    validarModelo(modelo);
    if (!Array.isArray(rutas) || !rutas.every((r) => typeof r === 'string')) throw new ErrorApp('IMAGEN_INVALIDA', 'No pude leer los archivos soltados.');
    const imagenes = rutas.filter((r) => /\.(png|jpe?g|webp)$/i.test(r));
    if (imagenes.length) cola.agregar(imagenes, modelo);
    if (imagenes.length < rutas.length) {
      throw new ErrorApp('IMAGEN_INVALIDA', 'Solo se admiten imágenes PNG, JPG o WEBP guardadas en el equipo. Omití el resto.');
    }
  },
  'cola:cancelar': (id) => cola.cancelar(id),
  'cola:reintentar': (id) => cola.reintentar(id),
  'cola:reanudar': () => cola.reanudar(),
  'cola:limpiar': () => cola.limpiar(),
  'personajes:listar': async () => listarPersonajes(await raiz()),
  'personajes:exportar': async (carpeta, version) => {
    const base = await raiz();
    await rutaDe(base, carpeta, version ? 'stl' : 'glb', version);
    const r = await dialog.showSaveDialog(ventana!, {
      title: version ? 'Exportar STL' : 'Exportar GLB',
      defaultPath: join(app.getPath('downloads'), version ? `${carpeta} ${version}.stl` : `${carpeta}.glb`),
      filters: [version ? { name: 'Malla para imprimir (STL)', extensions: ['stl'] } : { name: 'Modelo 3D (GLB)', extensions: ['glb'] }],
    });
    if (r.canceled) return undefined;
    await exportar(base, carpeta, r.filePath, version);
    return r.filePath;
  },
  'personajes:abrir': async (carpeta, version) => shell.showItemInFolder(await rutaDe(await raiz(), carpeta, version ? 'stl' : 'glb', version)),
  'stl:versiones': async (carpeta) =>
    (await listarVersiones(await raiz(), carpeta)).map((v) => ({ ...v, avisos: avisosDe(v.informe, v.opciones), imprimible: esImprimible(v.informe) })),
  'stl:estado': estadoStl,
  'stl:crear': crear,
  'stl:cancelar': () => {
    if (!stl) return;
    stl.etapa = 'Cancelando';
    stl.control.abort();
    avisarStl();
  },
  'cambio:proponer': async (carpeta, opciones, texto, desde) => {
    if (peticion) throw new ErrorApp('CLAUDE_FALLO', 'Ya hay una petición en curso. Espera o cancélala.');
    if (typeof texto !== 'string') throw new ErrorApp('CONFIG_INVALIDA', 'Describe el cambio.');
    const control = (peticion = new AbortController());
    try {
      const base = await raiz();
      const p: Peticion = { raiz: base, carpeta, texto, opciones: validarOpciones(opciones) };
      if (desde && 'version' in desde) p.previo = { script: await leerCambio(base, carpeta, desde.version) };
      else if (desde) p.previo = { script: buscarPropuesta(desde.propuesta, carpeta).script, error: String(desde.error) };
      const r = await pedirCambio(p, await buscarClaude(), control.signal);
      if (r.tipo === 'imposible') return { imposible: r.resumen };
      return guardarPropuesta({ carpeta, peticion: texto.trim(), resumen: r.resumen, script: r.script });
    } catch (e) {
      if (e instanceof ErrorApp && e.codigo === 'CANCELADO') return undefined;
      throw e;
    } finally {
      peticion = undefined;
    }
  },
  'cambio:reusar': async (carpeta, version) => {
    const base = await raiz();
    const v = (await listarVersiones(base, carpeta)).find((x) => x.nombre === version);
    if (!v?.cambio) throw new ErrorApp('PERSONAJE_INVALIDO', 'Esa versión no tiene ningún cambio guardado.');
    return guardarPropuesta({ carpeta, ...v.cambio, script: await leerCambio(base, carpeta, version) });
  },
  'cambio:cancelar': () => peticion?.abort(),
  'ajustes:leer': ajustes,
  'ajustes:guardar': async (config) => {
    await guardarConfig(config);
    return ajustes();
  },
  'ajustes:elegirCarpeta': async () => {
    const r = await dialog.showOpenDialog(ventana!, { title: 'Carpeta de personajes', properties: ['openDirectory', 'createDirectory'] });
    return r.canceled ? undefined : r.filePaths[0];
  },
  'ajustes:elegirBlender': async () => {
    const r = await dialog.showOpenDialog(ventana!, { title: 'Elegir blender.exe', properties: ['openFile'], filters: [{ name: 'Blender', extensions: ['exe'] }] });
    return r.canceled ? undefined : r.filePaths[0];
  },
  'comfy:probar': async () => detectarComfy((await leerConfig()).puertoComfy),
};

const esNuestra = (url: string) => url.split(/[?#]/)[0] === paginaLocal || (paginaDev !== undefined && new URL(url).origin === new URL(paginaDev).origin);

for (const [canal, accion] of Object.entries(acciones)) {
  ipcMain.handle(canal, async (e, ...args): Promise<Respuesta<unknown>> => {
    if (!e.senderFrame || !esNuestra(e.senderFrame.url)) return { ok: false, error: { mensaje: 'Petición no permitida.' } };
    try {
      return { ok: true, valor: await (accion as (...a: unknown[]) => unknown)(...args) };
    } catch (err) {
      if (err instanceof ErrorApp) return { ok: false, error: { codigo: err.codigo, mensaje: err.message, ...(err.detalle === undefined ? {} : { detalle: err.detalle }) } };
      return { ok: false, error: { mensaje: 'Error inesperado.', detalle: String(err) } };
    }
  });
}

/** mini://personaje/<carpeta>/<glb|imagen> o mini://personaje/<carpeta>/stl/<versión> */
async function servir(peticion: Request): Promise<Response> {
  try {
    const u = new URL(peticion.url);
    const [carpeta, que, version, ...resto] = u.pathname.slice(1).split('/').map(decodeURIComponent);
    if (u.host !== 'personaje' || !carpeta || (que !== 'glb' && que !== 'imagen' && que !== 'stl') || (version !== undefined) !== (que === 'stl') || resto.length) return new Response(null, { status: 404 });
    const r = await net.fetch(pathToFileURL(await rutaDe(await raiz(), carpeta, que, version)).href);
    const headers = new Headers(r.headers);
    headers.set('Access-Control-Allow-Origin', '*');
    return new Response(r.body, { status: r.status, headers });
  } catch {
    return new Response(null, { status: 404 });
  }
}

function crearVentana(): void {
  const v = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 900,
    minHeight: 600,
    title: 'Miniaturas',
    backgroundColor: '#120c1e',
    // Instalada, usa el icono del propio .exe.
    ...(app.isPackaged ? {} : { icon: join(app.getAppPath(), 'recursos', 'icono.png') }),
    autoHideMenuBar: true,
    webPreferences: { preload: join(aqui, '../preload/index.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  ventana = v;
  v.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  v.webContents.on('will-navigate', (e) => e.preventDefault());
  v.on('close', (e) => {
    if (cierreConfirmado || (!cola.ocupada && !stl)) return;
    e.preventDefault();
    void confirmarCierre(v);
  });
  void (paginaDev ? v.loadURL(paginaDev) : v.loadFile(join(aqui, '../renderer/index.html')));
}

async function confirmarCierre(v: BrowserWindow): Promise<void> {
  const { response } = await dialog.showMessageBox(v, {
    type: 'question',
    message: 'Hay trabajo sin terminar',
    detail: 'Si cierras ahora se cancela lo que está en curso y se pierde la cola.',
    buttons: ['Seguir trabajando', 'Cancelar y cerrar'],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
  });
  if (response !== 1) return;
  // Se da un margen a ComfyUI para que suelte el trabajo; después se cierra igual.
  stl?.control.abort();
  await Promise.race([Promise.all([cola.cerrar(), stl?.fin]), new Promise((ok) => setTimeout(ok, 5000))]);
  cierreConfirmado = true;
  v.close();
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => {
    if (ventana?.isMinimized()) ventana.restore();
    ventana?.focus();
  });
  app.on('window-all-closed', () => app.quit());
  app.on('before-quit', () => peticion?.abort());
  void app.whenReady().then(() => {
    protocol.handle('mini', servir);
    crearVentana();
  });
}
