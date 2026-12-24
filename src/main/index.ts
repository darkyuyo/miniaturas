import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { app, BrowserWindow, dialog, ipcMain, net, protocol, shell } from 'electron';
import { Cola } from '../core/cola.ts';
import { detectarComfy } from '../core/comfy.ts';
import { carpetaPorDefecto, guardarConfig, leerConfig, type Config } from '../core/config.ts';
import { ErrorApp } from '../core/errores.ts';
import { generar } from '../core/generar.ts';
import { exportarGlb, listarPersonajes, rutaDe } from '../core/historial.ts';
import type { Modelo } from '../core/workflow.ts';
import type { Ajustes, Canales, Respuesta } from '../preload/api.ts';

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
      rutaWorkflow: join(app.getAppPath(), 'workflows', 'imagen-a-3d.json'),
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
  'personajes:exportar': async (carpeta) => {
    const base = await raiz();
    await rutaDe(base, carpeta, 'glb');
    const r = await dialog.showSaveDialog(ventana!, {
      title: 'Exportar GLB',
      defaultPath: join(app.getPath('downloads'), `${carpeta}.glb`),
      filters: [{ name: 'Modelo 3D (GLB)', extensions: ['glb'] }],
    });
    if (r.canceled) return undefined;
    await exportarGlb(base, carpeta, r.filePath);
    return r.filePath;
  },
  'personajes:abrir': async (carpeta) => shell.showItemInFolder(await rutaDe(await raiz(), carpeta, 'glb')),
  'ajustes:leer': ajustes,
  'ajustes:guardar': async (config) => {
    await guardarConfig(config);
    return ajustes();
  },
  'ajustes:elegirCarpeta': async () => {
    const r = await dialog.showOpenDialog(ventana!, { title: 'Carpeta de personajes', properties: ['openDirectory', 'createDirectory'] });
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
      if (err instanceof ErrorApp) return { ok: false, error: { mensaje: err.message, ...(err.detalle === undefined ? {} : { detalle: err.detalle }) } };
      return { ok: false, error: { mensaje: 'Error inesperado.', detalle: String(err) } };
    }
  });
}

/** mini://personaje/<carpeta>/<glb|imagen> */
async function servir(peticion: Request): Promise<Response> {
  try {
    const u = new URL(peticion.url);
    const [carpeta, que, ...resto] = u.pathname.slice(1).split('/').map(decodeURIComponent);
    if (u.host !== 'personaje' || !carpeta || (que !== 'glb' && que !== 'imagen') || resto.length) return new Response(null, { status: 404 });
    const r = await net.fetch(pathToFileURL(await rutaDe(await raiz(), carpeta, que)).href);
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
    backgroundColor: '#16181c',
    autoHideMenuBar: true,
    webPreferences: { preload: join(aqui, '../preload/index.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  ventana = v;
  v.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  v.webContents.on('will-navigate', (e) => e.preventDefault());
  v.on('close', (e) => {
    if (cierreConfirmado || !cola.ocupada) return;
    e.preventDefault();
    void confirmarCierre(v);
  });
  void (paginaDev ? v.loadURL(paginaDev) : v.loadFile(join(aqui, '../renderer/index.html')));
}

async function confirmarCierre(v: BrowserWindow): Promise<void> {
  const { response } = await dialog.showMessageBox(v, {
    type: 'question',
    message: 'Hay personajes sin terminar',
    detail: 'Si cierras ahora se cancela la generación en curso y se pierde la cola.',
    buttons: ['Seguir generando', 'Cancelar y cerrar'],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
  });
  if (response !== 1) return;
  // Se da un margen a ComfyUI para que suelte el trabajo; después se cierra igual.
  await Promise.race([cola.cerrar(), new Promise((ok) => setTimeout(ok, 5000))]);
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
  void app.whenReady().then(() => {
    protocol.handle('mini', servir);
    crearVentana();
  });
}
