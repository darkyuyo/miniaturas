import { readFile } from 'node:fs/promises';
import { ErrorApp } from './errores.ts';

export type Modelo = 'pixal3d' | 'trellis2';

export interface Nodo {
  class_type: string;
  inputs: Record<string, unknown>;
  _meta?: { title?: string };
}
export type Workflow = Record<string, Nodo>;

/** Margen de recorte que ComfyUI recomienda para cada modelo. */
const MARGEN: Record<Modelo, number> = { pixal3d: 1.1, trellis2: 1.0 };
const TIPOS_GUARDAR = ['SaveGLB', 'Save3DAdvanced'];

const falla = (mensaje: string) => new ErrorApp('WORKFLOW_INVALIDO', mensaje);

export async function cargarWorkflow(ruta: string): Promise<Workflow> {
  let texto: string;
  try {
    texto = await readFile(ruta, 'utf8');
  } catch {
    throw falla(`No encuentro el workflow en ${ruta}.`);
  }
  let datos: unknown;
  try {
    datos = JSON.parse(texto.replace(/^\uFEFF/, ''));
  } catch {
    throw falla(`El workflow ${ruta} no es un JSON válido. Vuelve a exportarlo desde ComfyUI.`);
  }
  return validarWorkflow(datos);
}

export function validarWorkflow(datos: unknown): Workflow {
  if (!datos || typeof datos !== 'object' || Array.isArray(datos) || Object.keys(datos).length === 0) {
    throw falla('El workflow está vacío. Vuelve a exportarlo desde ComfyUI en formato API.');
  }
  if (Array.isArray((datos as { nodes?: unknown }).nodes)) {
    throw falla('El workflow está en el formato normal de ComfyUI. Expórtalo con la opción "Exportar (API)".');
  }
  for (const [id, nodo] of Object.entries(datos)) {
    if (typeof nodo?.class_type !== 'string' || !nodo.inputs || typeof nodo.inputs !== 'object') {
      throw falla(`El nodo ${id} del workflow no tiene el formato API esperado. Vuelve a exportarlo.`);
    }
  }
  return datos as Workflow;
}

/** Busca un único nodo por tipo y, si hace falta, por título. Nunca por ID. */
function buscarUnico(wf: Workflow, tipos: string[], siFalta: string, titulo?: RegExp): string {
  const hallados = Object.entries(wf).filter(
    ([, n]) => tipos.includes(n.class_type) && (!titulo || titulo.test(n._meta?.title ?? '')),
  );
  if (hallados.length === 0) throw falla(siFalta);
  if (hallados.length > 1) {
    const lista = hallados.map(([id, n]) => `${n._meta?.title ?? n.class_type} (nodo ${id})`).join(', ');
    throw falla(`El workflow tiene varios nodos ${tipos.join('/')} y no sé cuál usar: ${lista}. Deja solo uno.`);
  }
  return hallados[0]![0];
}

export interface NodosClave {
  imagen: string;
  interruptor: string;
  recorte: string;
  guardar: string;
}

export function localizarNodos(wf: Workflow): NodosClave {
  return {
    imagen: buscarUnico(wf, ['LoadImage'], 'Al workflow le falta el nodo "Cargar imagen" (LoadImage).'),
    interruptor: buscarUnico(
      wf,
      ['PrimitiveBoolean'],
      'Al workflow le falta el interruptor de modelo: un nodo PrimitiveBoolean con "Trellis" en el título.',
      /trellis/i,
    ),
    recorte: buscarUnico(
      wf,
      ['ImageCropToMask'],
      'Al workflow le falta el nodo "Recortar imagen a máscara" (ImageCropToMask).',
    ),
    guardar: buscarUnico(
      wf,
      TIPOS_GUARDAR,
      'Al workflow le falta un nodo que guarde el GLB. En ComfyUI agrega "Guardar 3D (Avanzado)" (Save3DAdvanced), conéctalo al modelo final y vuelve a exportar en formato API.',
    ),
  };
}

export interface OpcionesWorkflow {
  imagen: string;
  modelo: Modelo;
  prefijo: string;
}

/** Devuelve una copia lista para enviar; el workflow recibido no cambia. */
export function prepararWorkflow(base: Workflow, op: OpcionesWorkflow): { workflow: Workflow; nodos: NodosClave } {
  const workflow = structuredClone(base);
  const nodos = localizarNodos(workflow);
  workflow[nodos.imagen]!.inputs.image = op.imagen;
  workflow[nodos.interruptor]!.inputs.value = op.modelo === 'trellis2';
  workflow[nodos.recorte]!.inputs.pad_factor = MARGEN[op.modelo];
  // Prefijo único: obliga a ComfyUI a escribir un archivo nuevo aunque el resto esté en caché.
  workflow[nodos.guardar]!.inputs.filename_prefix = op.prefijo;
  return { workflow, nodos };
}

const ETAPAS: [RegExp, string][] = [
  [/^(LoadImage|RemoveBackground|LoadBackgroundRemovalModel|ImageCropToMask|MaskPreview|LoadMoGeModel|MoGe.*|CLIPVisionLoader|Pixal3DConditioning|Trellis2Conditioning)$/, 'Preparando la imagen'],
  [/^(EmptyTrellis2LatentStructure|VaeDecodeStructureTrellis2)$/, 'Creando la estructura'],
  [/^(Trellis2ShapeStage|Trellis2UpsampleStage|VaeDecodeShapeTrellis)$/, 'Creando la forma'],
  [/^(Trellis2TextureStage|VaeDecodeTextureTrellis)$/, 'Creando los colores'],
  [/^(GetMeshInfo|RemeshMesh|DecimateMesh|UnwrapMesh|MeshSmoothNormals)$/, 'Procesando la malla'],
  [/^(Bake.*|ApplyTextureToMesh)$/, 'Aplicando la textura'],
  [/^(MeshToFile3D|SaveGLB|Save3DAdvanced)$/, 'Guardando el GLB'],
];

/** Etapa legible de un nodo, o undefined si es auxiliar (interruptores, vistas previas...). */
export function etapaDe(wf: Workflow, id: string): string | undefined {
  const nodo = wf[id];
  if (!nodo) return undefined;
  if (nodo.class_type === 'KSampler') {
    // Hay varios KSampler: el nodo que les da el latente dice qué están generando.
    const origen = nodo.inputs.latent_image;
    const previo = Array.isArray(origen) ? wf[String(origen[0])] : undefined;
    return previo && previo.class_type !== 'KSampler' ? etapaDe(wf, String((origen as unknown[])[0])) : undefined;
  }
  return ETAPAS.find(([patron]) => patron.test(nodo.class_type))?.[1];
}
