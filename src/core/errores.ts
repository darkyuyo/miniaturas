export type CodigoError =
  | 'COMFY_CERRADO'
  | 'COMFY_RECHAZO'
  | 'COMFY_FALLO'
  | 'SIN_VRAM'
  | 'SIN_RAM'
  | 'WORKFLOW_INVALIDO'
  | 'IMAGEN_INVALIDA'
  | 'GLB_INVALIDO'
  | 'CONFIG_INVALIDA'
  | 'PERSONAJE_INVALIDO'
  | 'EXPORTAR_FALLO'
  | 'BLENDER_FALTA'
  | 'BLENDER_FALLO'
  | 'CLAUDE_FALTA'
  | 'CLAUDE_FALLO'
  | 'SCRIPT_FALLO'
  | 'CANCELADO';

/** Error previsto, con un mensaje en español listo para mostrar. */
export class ErrorApp extends Error {
  readonly codigo: CodigoError;
  readonly detalle: string | undefined;

  constructor(codigo: CodigoError, mensaje: string, detalle?: string) {
    super(mensaje);
    this.name = 'ErrorApp';
    this.codigo = codigo;
    this.detalle = detalle;
  }
}
