import { describe, expect, it } from 'vitest';
import { cargarWorkflow, etapaDe, localizarNodos, prepararWorkflow, validarWorkflow, type Workflow } from '../src/core/workflow.ts';

const real = await cargarWorkflow('workflows/imagen-a-3d.json');
const op = { imagen: 'miniaturas/a.png', prefijo: 'miniaturas/x' };

describe('workflow', () => {
  it('ajusta imagen, modelo, recorte y prefijo sin tocar el original', () => {
    const antes = JSON.stringify(real);
    for (const [modelo, valor, margen] of [['pixal3d', false, 1.1], ['trellis2', true, 1.0]] as const) {
      const { workflow: w, nodos: n } = prepararWorkflow(real, { ...op, modelo });
      expect(w[n.imagen]!.inputs.image).toBe('miniaturas/a.png');
      expect(w[n.interruptor]!.inputs.value).toBe(valor);
      expect(w[n.recorte]!.inputs.pad_factor).toBe(margen);
      expect(w[n.guardar]!.inputs.filename_prefix).toBe('miniaturas/x');
    }
    expect(JSON.stringify(real)).toBe(antes);
  });

  it('encuentra los nodos aunque cambien los ID', () => {
    const texto = JSON.stringify(real).replace(/"(\d+)"/g, '"n$1"');
    const n = localizarNodos(JSON.parse(texto) as Workflow);
    expect(Object.values(n)).toEqual(Object.values(localizarNodos(real)).map((id) => `n${id}`));
  });

  it('avisa si falta el nodo que guarda el GLB', () => {
    const w = structuredClone(real);
    delete w[localizarNodos(w).guardar];
    expect(() => localizarNodos(w)).toThrow(/falta un nodo que guarde el GLB/);
  });

  it('rechaza un workflow vacío o en formato normal', () => {
    expect(() => validarWorkflow({})).toThrow(/vacío/);
    expect(() => validarWorkflow({ nodes: [], links: [] })).toThrow(/Exportar \(API\)/);
  });

  it('distingue la etapa de cada KSampler', () => {
    const etapas = Object.keys(real).filter((id) => real[id]!.class_type === 'KSampler').map((id) => etapaDe(real, id));
    expect(etapas.sort()).toEqual(['Creando la estructura', 'Creando la forma', 'Creando la forma', 'Creando los colores']);
  });
});
