import { randomUUID } from 'node:crypto';
import { basename } from 'node:path';
import { ErrorApp } from './errores.ts';
import type { Avance, Resultado } from './generar.ts';
import type { Modelo } from './workflow.ts';

export type EstadoTrabajo = 'pendiente' | 'generando' | 'cancelando' | 'listo' | 'error' | 'cancelado';

export interface Trabajo {
  id: string;
  imagen: string;
  nombre: string;
  modelo: Modelo;
  estado: EstadoTrabajo;
  /** Momento en que empezó a generarse, en milisegundos. */
  inicio?: number;
  etapa?: string;
  paso?: { valor: number; max: number };
  segundos?: number;
  /** Nombre de la carpeta del personaje, cuando está listo. */
  carpeta?: string;
  error?: { mensaje: string; detalle?: string };
}

export interface EstadoCola {
  trabajos: Trabajo[];
  /** Motivo de la pausa. La cola se pausa sola si ComfyUI no responde. */
  pausa?: string;
}

export type Generador = (t: { imagen: string; modelo: Modelo }, alAvanzar: (a: Avance) => void, senal: AbortSignal) => Promise<Resultado>;

/** Cola en memoria que genera los personajes de a uno. */
export class Cola {
  private trabajos: Trabajo[] = [];
  private pausa: string | undefined;
  private actual: { id: string; control: AbortController; fin: Promise<void> } | undefined;
  private readonly generar: Generador;
  private readonly alCambiar: (e: EstadoCola) => void;

  constructor(generar: Generador, alCambiar: (e: EstadoCola) => void = () => {}) {
    this.generar = generar;
    this.alCambiar = alCambiar;
  }

  estado(): EstadoCola {
    return structuredClone({ trabajos: this.trabajos, ...(this.pausa === undefined ? {} : { pausa: this.pausa }) });
  }

  get ocupada(): boolean {
    return this.trabajos.some((t) => t.estado === 'pendiente') || this.actual !== undefined;
  }

  agregar(imagenes: string[], modelo: Modelo): void {
    for (const imagen of imagenes) {
      this.trabajos.push({ id: randomUUID(), imagen, nombre: basename(imagen), modelo, estado: 'pendiente' });
    }
    this.avisar();
    this.seguir();
  }

  cancelar(id: string): void {
    const t = this.trabajos.find((x) => x.id === id);
    if (t?.estado === 'pendiente') t.estado = 'cancelado';
    else if (t?.estado === 'generando') {
      t.estado = 'cancelando';
      this.actual?.control.abort();
    } else return;
    this.avisar();
  }

  /** Vuelve a poner al final un trabajo fallido o cancelado. */
  reintentar(id: string): void {
    const i = this.trabajos.findIndex((t) => t.id === id && (t.estado === 'error' || t.estado === 'cancelado'));
    if (i < 0) return;
    const [t] = this.trabajos.splice(i, 1);
    this.pausa = undefined;
    this.agregar([t!.imagen], t!.modelo);
  }

  reanudar(): void {
    this.pausa = undefined;
    this.avisar();
    this.seguir();
  }

  /** Quita de la lista los trabajos terminados. No borra ningún archivo. */
  limpiar(): void {
    this.trabajos = this.trabajos.filter((t) => ['pendiente', 'generando', 'cancelando'].includes(t.estado));
    this.avisar();
  }

  /** Cancela todo y espera a que ComfyUI suelte el trabajo en curso. */
  async cerrar(): Promise<void> {
    for (const t of this.trabajos) if (t.estado === 'pendiente') t.estado = 'cancelado';
    if (this.actual) this.cancelar(this.actual.id);
    await this.actual?.fin;
  }

  private avisar(): void {
    this.alCambiar(this.estado());
  }

  private seguir(): void {
    if (this.actual || this.pausa !== undefined) return;
    const t = this.trabajos.find((x) => x.estado === 'pendiente');
    if (!t) return;
    const control = new AbortController();
    t.estado = 'generando';
    t.inicio = Date.now();
    t.etapa = 'Conectando con ComfyUI';
    this.actual = { id: t.id, control, fin: this.procesar(t, control.signal) };
    this.avisar();
  }

  private async procesar(t: Trabajo, senal: AbortSignal): Promise<void> {
    try {
      const r = await this.generar({ imagen: t.imagen, modelo: t.modelo }, (a) => this.avanzar(t, a), senal);
      t.estado = 'listo';
      t.carpeta = basename(r.carpeta);
      t.segundos = r.segundos;
    } catch (e) {
      if (e instanceof ErrorApp && e.codigo === 'CANCELADO') t.estado = 'cancelado';
      else {
        t.estado = 'error';
        t.error =
          e instanceof ErrorApp
            ? { mensaje: e.message, ...(e.detalle === undefined ? {} : { detalle: e.detalle }) }
            : { mensaje: 'Error inesperado.', detalle: String(e) };
        // Sin ComfyUI fallarían todos los siguientes: mejor esperar al usuario.
        if (e instanceof ErrorApp && e.codigo === 'COMFY_CERRADO') this.pausa = e.message;
      }
    }
    delete t.paso;
    delete t.etapa;
    this.actual = undefined;
    this.avisar();
    this.seguir();
  }

  private avanzar(t: Trabajo, a: Avance): void {
    delete t.paso;
    if (a.tipo === 'espera') t.etapa = a.delante ? `En cola de ComfyUI, con ${a.delante} delante` : 'En cola de ComfyUI';
    else {
      t.etapa = a.etapa;
      if (a.tipo === 'paso') t.paso = { valor: a.valor, max: a.max };
    }
    this.avisar();
  }
}
