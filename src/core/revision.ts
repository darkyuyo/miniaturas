/** Módulos que un cambio de geometría puede necesitar y que no dan acceso al equipo por sí solos. */
const MODULOS = new Set(['bpy', 'bmesh', 'math', 'mathutils', 'random', 'numpy']);

const REGLAS: [RegExp, string][] = [
  [/\b(open|exec|eval|compile|__import__|input|breakpoint)\s*\(/, 'abre archivos o ejecuta código'],
  [/\b(getattr|setattr|globals|locals|vars|__\w+__)\b/, 'accede a partes internas de Python'],
  [/\b(os|sys|subprocess|socket|shutil|pathlib|urllib|requests|ctypes|importlib|builtins|http|winreg)\b\s*\./, 'usa el sistema, los archivos o la red'],
  [/\bbpy\s*\.\s*(app|utils|path|msgbus|types)\b/, 'usa funciones de Blender ajenas a la geometría'],
  [/\bbpy\s*\.\s*ops\s*\.\s*(wm|export\w*|import\w*|file|image|script|text|preferences|extensions|render|sound)\b/, 'abre, guarda o ejecuta archivos desde Blender'],
  [/\bbpy\s*\.\s*data\s*\.\s*(libraries|texts|images|sounds|movieclips|fonts)\b/, 'carga archivos desde Blender'],
  [/\b(save|savez|savetxt|tofile|load|loadtxt|fromfile|memmap|genfromtxt|dump|write|write_text|write_bytes|unlink|remove_dirs|rmtree)\s*\(/, 'lee o escribe archivos'],
  [/\.driver_add\b|\bdriver_namespace\b|\bas_module\b/, 'ejecuta código de forma indirecta'],
  [/[A-Za-z]:\\|\\\\|https?:|\.\.\//, 'contiene una ruta o una dirección web'],
  [/[\u0000-\u0008\u000b-\u001f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/, 'contiene caracteres invisibles'],
];

export interface Sospecha {
  /** Número de línea, desde 1. */
  linea: number;
  motivo: string;
}

/** Señala lo que conviene mirar antes de aprobar. Es una ayuda para leer, no una garantía. */
export function revisarScript(script: string): Sospecha[] {
  const halladas: Sospecha[] = [];
  script.split('\n').forEach((texto, i) => {
    const motivos = new Set<string>();
    const desde = /^\s*from\s+([\w.]+)\s+import\b/.exec(texto)?.[1];
    const lista = /(?:^|[;:])\s*import\s+(.+)/.exec(texto)?.[1];
    const modulos = desde ? [desde] : (lista?.split('#')[0]!.split(',').map((m) => m.trim().split(/\s+/)[0]!) ?? []);
    for (const m of modulos) if (!MODULOS.has(m.split('.')[0]!)) motivos.add(`importa "${m}"`);
    for (const [patron, motivo] of REGLAS) if (patron.test(texto)) motivos.add(motivo);
    for (const motivo of motivos) halladas.push({ linea: i + 1, motivo });
  });
  return halladas;
}
