import { ref } from 'vue';
import type { Api, Canales, FalloApi } from '../preload/api.ts';
import type { Modelo } from '../core/workflow.ts';

declare global {
  interface Window {
    api: Api;
  }
}

/** Último error, para el aviso de la parte inferior. */
export const fallo = ref<FalloApi>();

/** Llama al proceso principal. Si falla muestra el aviso y devuelve undefined. */
export async function pedir<C extends keyof Canales>(canal: C, ...args: Parameters<Canales[C]>): Promise<ReturnType<Canales[C]> | undefined> {
  const r = await window.api.pedir(canal, ...args);
  if (r.ok) return r.valor;
  fallo.value = r.error;
  return undefined;
}

export const NOMBRE_MODELO: Record<Modelo, string> = { pixal3d: 'Pixal3D', trellis2: 'TRELLIS.2' };
export const urlDe = (carpeta: string, que: 'glb' | 'imagen' | 'stl', version?: string) =>
  `mini://personaje/${encodeURIComponent(carpeta)}/${que}${version ? `/${version}` : ''}`;
export const tiempo = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
