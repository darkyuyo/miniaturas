import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type { Api, Canales } from './api.ts';

const CANALES: Record<keyof Canales, true> = {
  'cola:estado': true,
  'cola:elegir': true,
  'cola:agregar': true,
  'cola:cancelar': true,
  'cola:reintentar': true,
  'cola:reanudar': true,
  'cola:limpiar': true,
  'personajes:listar': true,
  'personajes:exportar': true,
  'personajes:abrir': true,
  'stl:versiones': true,
  'stl:estado': true,
  'stl:crear': true,
  'stl:cancelar': true,
  'cambio:proponer': true,
  'cambio:reusar': true,
  'cambio:cancelar': true,
  'ajustes:leer': true,
  'ajustes:guardar': true,
  'ajustes:elegirCarpeta': true,
  'ajustes:elegirBlender': true,
  'comfy:probar': true,
};

const api: Api = {
  pedir: (canal, ...args) => {
    if (!Object.hasOwn(CANALES, canal)) return Promise.reject(new Error('Canal desconocido'));
    return ipcRenderer.invoke(canal, ...args);
  },
  alCambiarCola: (f) => void ipcRenderer.on('cola:cambio', (_e, estado) => f(estado)),
  alCambiarStl: (f) => void ipcRenderer.on('stl:cambio', (_e, estado) => f(estado)),
  rutaDeArchivo: (f) => webUtils.getPathForFile(f),
};

contextBridge.exposeInMainWorld('api', api);
