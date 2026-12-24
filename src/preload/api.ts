import type { OpcionesStl, Version } from '../core/blender.ts';
import type { Sospecha } from '../core/revision.ts';
import type { EstadoCola } from '../core/cola.ts';
import type { InfoComfy } from '../core/comfy.ts';
import type { Config } from '../core/config.ts';
import type { Personaje } from '../core/historial.ts';
import type { Modelo } from '../core/workflow.ts';

export interface FalloApi {
  codigo?: string;
  mensaje: string;
  detalle?: string;
}
/** Los errores viajan como datos: Electron pierde los campos propios de las excepciones. */
export type Respuesta<T> = { ok: true; valor: T } | { ok: false; error: FalloApi };

export interface Ajustes {
  config: Config;
  /** Carpeta que se usa si no se elige otra. */
  carpetaPorDefecto: string;
}

/** Una versión con lo que la interfaz necesita ya calculado. */
export interface VersionVista extends Version {
  avisos: string[];
  imprimible: boolean;
}

/** Script pendiente de aprobar. Se ejecuta por su id: la interfaz no puede enviar código. */
export interface PropuestaVista {
  id: string;
  peticion: string;
  resumen: string;
  script: string;
  sospechas: Sospecha[];
}

export interface EstadoStl {
  carpeta: string;
  etapa: string;
  inicio: number;
}

export interface Canales {
  'cola:estado': () => EstadoCola;
  'cola:elegir': (modelo: Modelo) => void;
  'cola:agregar': (rutas: string[], modelo: Modelo) => void;
  'cola:cancelar': (id: string) => void;
  'cola:reintentar': (id: string) => void;
  'cola:reanudar': () => void;
  'cola:limpiar': () => void;
  'personajes:listar': () => Personaje[];
  'personajes:exportar': (carpeta: string, version?: string) => string | undefined;
  'personajes:abrir': (carpeta: string, version?: string) => void;
  'stl:versiones': (carpeta: string) => VersionVista[];
  'stl:estado': () => EstadoStl | undefined;
  /** Devuelve undefined si se canceló. */
  'stl:crear': (carpeta: string, opciones: OpcionesStl, propuesta?: string) => Version | undefined;
  'stl:cancelar': () => void;
  /** Pide un script a Claude. Devuelve undefined si se canceló. */
  'cambio:proponer': (carpeta: string, opciones: OpcionesStl, texto: string, desde?: { version: string } | { propuesta: string; error: string }) => PropuestaVista | { imposible: string } | undefined;
  'cambio:reusar': (carpeta: string, version: string) => PropuestaVista;
  'cambio:cancelar': () => void;
  'ajustes:leer': () => Ajustes;
  'ajustes:guardar': (config: Config) => Ajustes;
  'ajustes:elegirCarpeta': () => string | undefined;
  'ajustes:elegirBlender': () => string | undefined;
  'comfy:probar': () => InfoComfy;
}

export type Pedir = <C extends keyof Canales>(canal: C, ...args: Parameters<Canales[C]>) => Promise<Respuesta<ReturnType<Canales[C]>>>;

export interface Api {
  pedir: Pedir;
  alCambiarCola: (f: (e: EstadoCola) => void) => void;
  alCambiarStl: (f: (e: EstadoStl | undefined) => void) => void;
  rutaDeArchivo: (f: File) => string;
}
