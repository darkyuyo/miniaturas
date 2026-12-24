"""De GLB a STL imprimible, en milímetros.

Uso: blender -b --factory-startup --python-exit-code 1 -P crear_stl.py -- opciones.json
Escribe en la salida líneas "@@{json}" con el avance y, al final, el informe.
"""
import json
import os
import sys
import time

import bpy
import numpy as np
import openvdb as vdb

sys.dont_write_bytecode = True
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from malla import componentes, escribir_stl, volumenes  # noqa: E402
from validar_stl import validar  # noqa: E402

APOYO = 0.5  # Lo que esté a menos de esto del suelo se apoya en la base.
SELLO = 0.15  # Radio con el que se cierran huecos si la malla está abierta.
SALIENTE = (0.3, 1.3)  # Entre estos mm que sobresale una parte fina, se le exige de nada a todo el grosor.
CANTO = 0.15  # Parte del engrosado que recibe el canto de una tela, donde solo cambiaría la silueta.
RESTO = 0.5  # Las piezas sueltas de menos de estos mm³ se borran del resultado.
MOTA = 1.0  # Y las de menos de estos mm de lado, antes de engrosarlas.
MAX_VOXELES = 80e6


def emitir(**datos):
    print("@@" + json.dumps(datos), flush=True)


def etapa(texto):
    emitir(etapa=texto)


class ErrorScript(Exception):
    """El cambio aprobado por el usuario falló al ejecutarse."""


def malla_de(o):
    """Vértices y triángulos de un objeto en coordenadas del mundo, con sus modificadores."""
    evaluado = o.evaluated_get(bpy.context.evaluated_depsgraph_get())
    m = evaluado.to_mesh()
    m.calc_loop_triangles()
    v = np.empty(len(m.vertices) * 3, np.float32)
    m.vertices.foreach_get("co", v)
    t = np.empty(len(m.loop_triangles) * 3, np.int32)
    m.loop_triangles.foreach_get("vertices", t)
    mundo = np.array(o.matrix_world)
    v = v.reshape(-1, 3) @ mundo[:3, :3].T + mundo[:3, 3]
    t = t.reshape(-1, 3)
    if np.linalg.det(mundo[:3, :3]) < 0:
        t = t[:, ::-1]
    evaluado.to_mesh_clear()
    return v, t


def aplicar_cambio(ruta, v, t, altura, base):
    """Ejecuta el script aprobado y devuelve las mallas que deja y si trae su propia base."""
    import math
    import random
    import traceback

    import bmesh
    import mathutils

    bpy.ops.wm.read_factory_settings(use_empty=True)
    m = bpy.data.meshes.new("personaje")
    m.vertices.add(len(v))
    m.vertices.foreach_set("co", v.astype(np.float32).ravel())
    m.loops.add(len(t) * 3)
    m.loops.foreach_set("vertex_index", t.astype(np.int32).ravel())
    m.polygons.add(len(t))
    m.polygons.foreach_set("loop_start", np.arange(0, len(t) * 3, 3, dtype=np.int32))
    m.update(calc_edges=True)
    personaje = bpy.data.objects.new("personaje", m)
    bpy.context.scene.collection.objects.link(personaje)
    bpy.context.view_layer.objects.active = personaje
    entorno = {
        "__name__": "cambio", "bpy": bpy, "bmesh": bmesh, "math": math, "random": random, "np": np, "numpy": np,
        "mathutils": mathutils, "personaje": personaje, "ALTURA": altura, "BASE": base, "GROSOR_BASE": 3, "base_propia": False,
    }  # fmt: skip
    with open(ruta, encoding="utf8") as f:
        texto = f.read()
    try:
        exec(compile(texto, "cambio.py", "exec"), entorno)
        bpy.context.view_layer.update()
    except Exception as e:
        raise ErrorScript(traceback.format_exc()) from e
    mallas = [malla_de(o) for o in bpy.context.scene.objects if o.type == "MESH" and not o.hide_render]
    mallas = [(a, b) for a, b in mallas if len(b)]
    if not mallas:
        raise ErrorScript("El script no dejó ninguna malla en la escena")
    if not all(np.isfinite(a).all() for a, _ in mallas):
        raise ErrorScript("El script dejó coordenadas no válidas")
    if np.ptp(np.concatenate([a for a, _ in mallas]), axis=0).max() > 400:
        raise ErrorScript("El resultado mide más de 400 mm")
    return mallas, bool(entorno.get("base_propia"))


def cargar_glb(ruta):
    # La escena inicial de Blender trae un cubo: hay que vaciarla.
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=ruta)
    vs, ts, base = [], [], 0
    for o in bpy.context.scene.objects:
        if o.type != "MESH":
            continue
        m = o.data
        m.calc_loop_triangles()
        v = np.empty(len(m.vertices) * 3, np.float32)
        m.vertices.foreach_get("co", v)
        t = np.empty(len(m.loop_triangles) * 3, np.int32)
        m.loop_triangles.foreach_get("vertices", t)
        mundo = np.array(o.matrix_world)
        vs.append(v.reshape(-1, 3) @ mundo[:3, :3].T + mundo[:3, 3])
        ts.append(t.reshape(-1, 3) + base)
        base += len(m.vertices)
    if not base or not sum(len(t) for t in ts):
        raise ValueError("El GLB no contiene ninguna malla")
    v, inv = np.unique(np.concatenate(vs), axis=0, return_inverse=True)
    return v, inv.reshape(-1)[np.concatenate(ts)]


class Rejilla:
    """Pasa de mallas a campos de distancia (negativos por dentro) y al revés."""

    def __init__(self, minimo, maximo, voxel, banda):
        self.voxel, self.banda = voxel, banda
        self.origen = np.floor(np.asarray(minimo) / voxel).astype(int)
        self.forma = tuple(np.ceil(np.asarray(maximo) / voxel).astype(int) - self.origen + 1)
        self.transf = vdb.createLinearTransform(voxelSize=voxel)

    def recorte(self, v):
        """Rejilla alineada con esta que solo abarca una pieza, y su sitio dentro de esta."""
        margen = (self.banda + 2) * self.voxel
        fin = self.origen + self.forma
        a = np.clip(np.floor((v.min(0) - margen) / self.voxel).astype(int), self.origen, fin - 1)
        b = np.clip(np.ceil((v.max(0) + margen) / self.voxel).astype(int) + 1, a + 1, fin)
        parte = Rejilla.__new__(Rejilla)
        parte.voxel, parte.banda, parte.transf = self.voxel, self.banda, self.transf
        parte.origen, parte.forma = a, tuple(int(n) for n in b - a)
        return parte, tuple(slice(int(i), int(j)) for i, j in zip(a - self.origen, b - self.origen))

    def campo(self, v, t, banda=None):
        g = vdb.FloatGrid.createLevelSetFromPolygons(
            v.astype(np.float32), triangles=t.astype(np.uint32), transform=self.transf, halfWidth=banda or self.banda
        )
        a = np.empty(self.forma, np.float32)
        g.copyToArray(a, ijk=tuple(int(i) for i in self.origen))
        return a

    def malla(self, campo, iso=0.0):
        fondo = self.banda * self.voxel
        g = vdb.FloatGrid(fondo)
        g.transform = self.transf
        # Un valor justo en la superficie genera triángulos degenerados.
        a = np.where(np.abs(campo - iso) < 1e-4, iso + 1e-4, campo).astype(np.float32)
        g.copyFromArray(a, ijk=tuple(int(i) for i in self.origen))
        v, t, q = g.convertToPolygons(isovalue=iso, adaptivity=0)
        t = np.concatenate([t.reshape(-1, 3), q[:, [0, 1, 2]], q[:, [0, 2, 3]]]).astype(np.int64)
        if len(t) and volumenes(v, t).sum() < 0:
            t = t[:, ::-1]
        return v, t

    def eje(self, i):
        return ((np.arange(self.forma[i]) + self.origen[i]) * self.voxel).astype(np.float32)


def sin_huecos(v, t):
    """Quita las superficies interiores (volumen negativo): el modelo queda macizo."""
    e = componentes(len(v), t)
    return t[np.bincount(e, volumenes(v, t))[e] > 0]


def sin_restos(v, t):
    """Borra las piezas sueltas diminutas del modelo original."""
    e = componentes(len(v), t)
    n = e.max() + 1
    lo, hi = np.full((n, 3), np.inf), np.full((n, 3), -np.inf)
    for i in range(3):
        np.minimum.at(lo, e, v[t[:, i]])
        np.maximum.at(hi, e, v[t[:, i]])
    lado = (hi - lo).max(axis=1)
    queda = (lado >= MOTA) | (lado == lado.max())
    return v, t[queda[e]], int((~queda).sum())


def bordes_abiertos(v, t):
    a = np.sort(np.concatenate([t[:, [0, 1]], t[:, [1, 2]], t[:, [2, 0]]]), 1).astype(np.int64)
    return bool((np.unique(a[:, 0] * len(v) + a[:, 1], return_counts=True)[1] == 1).any())


def unir(r, mallas):
    """Une varias mallas que se atraviesan en un solo campo de distancias."""
    campo, abierta = cerrar(r, *mallas[0])
    if len(mallas) == 1:
        return campo, abierta
    for v, t in mallas[1:]:
        parte, hueco = r.recorte(v)
        otro, a = cerrar(parte, v, t)
        np.minimum(campo[hueco], otro, out=campo[hueco])
        abierta = abierta or a
    if not (campo < 0).any():
        return campo, abierta
    # Las distancias por dentro de la unión ya no son exactas: se vuelven a medir.
    v, t = r.malla(campo)
    return rellenar(r, campo, r.campo(v, sin_huecos(v, t))), abierta


def rellenar(r, campo, macizo):
    """Toma de "macizo" solo lo que está más adentro: volver a medir la superficie deja ondas."""
    return np.where(macizo < campo - r.voxel / 2, macizo, campo)


def cerrar(r, v, t):
    """Campo macizo del modelo. Si la malla tiene huecos que la vacían, los sella."""
    campo, sellado = r.campo(v, t), False
    if bordes_abiertos(v, t):
        va, ta = r.malla(campo, SELLO)
        vb, tb = r.malla(r.campo(va, sin_huecos(va, ta)), -SELLO)
        if len(tb):
            otro = r.campo(vb, tb)
            # Si los huecos no cambian el volumen, se conserva la malla original, con más detalle.
            if (otro < 0).sum() > 1.1 * (campo < 0).sum():
                campo, sellado = otro, True
    vc, tc = r.malla(campo)
    macizo = sin_huecos(vc, tc)
    return (rellenar(r, campo, r.campo(vc, macizo)) if len(macizo) < len(tc) else campo), sellado


def por_ejes(a, radio, juntar):
    """Aplica juntar(acumulado, desplazado) en una ventana cúbica, eje por eje."""
    for eje in range(3):
        b = np.moveaxis(a, eje, 0)
        c = b.copy()
        for k in range(1, radio + 1):
            juntar(c[k:], b[:-k], out=c[k:])
            juntar(c[:-k], b[k:], out=c[:-k])
        a = np.moveaxis(c, 0, eje)
    return a


def engrosar(r, campo, minimo, estricto):
    """Empuja hacia fuera la superficie de las partes finas, solo lo que les falta.

    En modo normal la exigencia crece con lo que sobresale la parte: un borde pegado al
    cuerpo conserva su forma y una espada o una tela suelta llega al grosor completo.
    """
    radio = minimo / 2
    desde, hasta = (0.0, 0.1) if estricto else SALIENTE
    banda = int(np.ceil((radio + hasta) / r.voxel)) + 2
    v, t = r.malla(campo, -radio)
    if len(t):
        exigencia = (r.campo(v, t, banda) - radio - desde) / (hasta - desde)
        np.clip(exigencia, 0, 1, out=exigencia)
    else:
        exigencia = np.ones(r.forma, np.float32)
    dentro = campo < 0.6 * r.voxel
    # Medio grosor local: la mayor profundidad que hay cerca. Un filo junto a algo grueso sigue afilado.
    medio = por_ejes(np.where(dentro, np.maximum(-campo, 0), 0), int(round(radio / r.voxel)), np.maximum)
    # Pegada al cuerpo, una lámina más fina que un vóxel también necesita algo o saldría agujereada.
    falta = np.maximum(exigencia * (radio - medio), 1.25 * r.voxel - medio)
    falta = np.where(dentro, np.maximum(falta, 0), 0).astype(np.float32)
    del medio, exigencia
    if not falta.any():
        return campo, False
    # El empuje varía despacio: a media resolución basta, y así no deja bultos.
    falta, peso = suavizar(reducir(falta)), suavizar(reducir(dentro.astype(np.float32)))
    empuje = np.divide(falta, peso, out=np.zeros_like(falta), where=peso > 1e-5)
    return campo - np.minimum(ampliar(empuje * silueta(r, campo, empuje), campo.shape), radio), True


def reducir(a):
    """Media de cada bloque de 2x2x2."""
    a = np.pad(a, [(0, n % 2) for n in a.shape], mode="edge")
    for eje in range(3):
        b = np.moveaxis(a, eje, 0)
        a = np.moveaxis((b[::2] + b[1::2]) / 2, 0, eje)
    return a


def ampliar(a, forma):
    """Deshace reducir() interpolando entre bloques."""
    for eje in range(3):
        b = np.moveaxis(a, eje, 0)
        antes, despues = np.concatenate([b[:1], b[:-1]]), np.concatenate([b[1:], b[-1:]])
        c = np.empty((len(b) * 2, *b.shape[1:]), np.float32)
        c[::2], c[1::2] = b * 0.75 + antes * 0.25, b * 0.75 + despues * 0.25
        a = np.moveaxis(c[: forma[eje]], 0, eje)
    return a


def suavizar(a, radio=2):
    for _ in range(2):
        a = por_ejes(a, radio, np.add) / (2 * radio + 1) ** 3
    return a


def silueta(r, campo, empuje):
    """Cuánto del empuje recibe cada punto según hacia dónde mira.

    Una tela engorda por sus dos caras y no por el canto, para no convertir sus bordes en
    cordones. Un cordón, que no tiene caras, engorda por igual.
    """
    c = reducir(campo)
    g = np.stack(np.gradient(c, 2 * r.voxel)).astype(np.float32)
    g *= (c > 0) & (c < 4 * r.voxel)
    zona = (empuje > 0.01) & (c > -4 * r.voxel)
    pares = [(0, 0), (0, 1), (0, 2), (1, 1), (1, 2), (2, 2)]
    j = np.empty((int(zona.sum()), 3, 3), np.float32)
    for a, b in pares:
        j[:, a, b] = j[:, b, a] = suavizar(g[a] * g[b])[zona]
    mayor = np.maximum(np.linalg.eigvalsh(j)[:, 2], 1e-9)
    d = np.stack(np.gradient(c, 2 * r.voxel))[:, zona].T
    d /= np.maximum(np.linalg.norm(d, axis=1, keepdims=True), 1e-6)
    parte = np.clip(np.einsum("ni,nij,nj->n", d, j, d) / mayor, 0, 1)
    f = np.ones(c.shape, np.float32)
    f[zona] = CANTO + (1 - CANTO) * parte
    return f


def poner_base(r, campo, diametro, grosor, propia):
    z = r.eje(2)
    suelo = int(np.searchsorted(z, 0))
    tope = int(np.searchsorted(z, APOYO))
    # Lo que casi toca el suelo se prolonga hasta la base, salvo puntas que dejarían pelillos.
    planta = campo[:, :, suelo : tope + 1].min(axis=2)
    nucleo = (planta < -0.15).astype(np.float32)[:, :, None]
    cerca = por_ejes(nucleo, int(np.ceil(0.4 / r.voxel)), np.maximum)[:, :, 0] > 0
    pilar = np.where(cerca, planta - 0.1, r.banda * r.voxel)
    centro = np.hypot(r.eje(0)[:, None], r.eje(1)[None, :])
    necesaria = float(2 * centro[pilar < 0].max()) if (pilar < 0).any() else 0.0
    if not propia:
        # Fuera del disco un pilar sería un taco suelto bajo el pie.
        pilar = np.maximum(pilar, centro - diametro / 2)
    if not propia:
        campo[:, :, z < -grosor / 2] = r.banda * r.voxel
    zona = (z >= -grosor / 2) & (z <= APOYO)
    # Al subir se estrecha, para que el pilar no asome por fuera del pie.
    campo[:, :, zona] = np.minimum(campo[:, :, zona], pilar[:, :, None] + np.maximum(z[zona], 0) * 0.5)
    contacto = float((pilar < 0).sum()) * r.voxel**2
    if propia:
        return campo, None, None
    x, y = r.eje(0)[:, None, None], r.eje(1)[None, :, None]
    lado = np.sqrt(x * x + y * y) - diametro / 2
    alto = np.abs(z + grosor / 2)[None, None, :] - grosor / 2
    disco = np.where(
        (lado > 0) & (alto > 0), np.hypot(np.maximum(lado, 0), np.maximum(alto, 0)), np.maximum(lado, alto)
    )
    return np.minimum(campo, disco), contacto, necesaria


def principal():
    with open(sys.argv[sys.argv.index("--") + 1], encoding="utf8") as f:
        op = json.load(f)
    inicio = time.time()
    voxel, minimo = op["voxel"], op["grosorMinimo"]
    base = op.get("base")

    etapa("Abriendo el modelo")
    v, t = cargar_glb(op["entrada"])
    giro = np.radians(op.get("inclinacion", 0))  # Positivo: hacia delante (-Y).
    c, s = np.cos(giro), np.sin(giro)
    v = v @ np.array([[1, 0, 0], [0, c, -s], [0, s, c]]).T
    alto = np.ptp(v[:, 2])
    if not alto > 0:
        raise ValueError("El modelo no tiene altura")
    # "cabeza" es la altura marcada a mano, como fracción del total.
    v = (v - [0, 0, v[:, 2].min()]) * (op["altura"] / (alto * op.get("cabeza", 1)))
    pies = v[v[:, 2] < max(1.0, op["altura"] * 0.04)]
    centro = (pies.min(0) + pies.max(0)) / 2
    v -= [centro[0], centro[1], 0]

    v, t, restos = sin_restos(v, t)
    mallas, propia = [(v, t)], False
    if op.get("cambio"):
        etapa("Aplicando el cambio")
        usados, inv = np.unique(t, return_inverse=True)
        mallas, propia = aplicar_cambio(op["cambio"], v[usados], inv.reshape(-1, 3), op["altura"], base["diametro"] if base else 0)
        v = np.concatenate([a for a, _ in mallas])
        if len(mallas) > 25:
            # Medir cada pieza por separado es lento: las más pequeñas van juntas.
            mallas.sort(key=lambda m: -np.ptp(m[0], axis=0).max())
            resto, n = mallas[24:], 0
            juntos = []
            for a, b in resto:
                juntos.append(b + n)
                n += len(a)
            mallas = mallas[:24] + [(np.concatenate([a for a, _ in resto]), np.concatenate(juntos))]

    # Las figuras grandes usan vóxeles mayores para no agotar la memoria.
    voxel = max(voxel, float(np.prod(np.ptp(v, axis=0) + 4) / MAX_VOXELES) ** (1 / 3))
    banda = int(np.ceil((minimo / 2 + 0.1) / voxel)) + 3
    margen = minimo + (banda + 2) * voxel
    lo, hi = v.min(0) - margen, v.max(0) + margen
    if base:
        radio = base["diametro"] / 2 + 5 * voxel
        lo = np.minimum(lo, [-radio, -radio, -base["grosor"] - 5 * voxel])
        hi = np.maximum(hi, [radio, radio, 0])
    r = Rejilla(lo, hi, voxel, banda)

    etapa("Cerrando la malla")
    campo, abierta = unir(r, mallas)
    if not (campo < 0).any():
        raise ValueError("El modelo no tiene volumen")
    etapa("Engrosando las partes finas")
    campo, engrosados = engrosar(r, campo, minimo, op.get("estricto", False))
    contacto = necesaria = None
    if base or propia:
        etapa("Uniendo la base")
        base = base or {"diametro": 25, "grosor": 3}
        campo, contacto, necesaria = poner_base(r, campo, base["diametro"], base["grosor"], propia)

    etapa("Creando el STL")
    v, t = r.malla(campo)
    e = componentes(len(v), t)
    vol = np.bincount(e, volumenes(v, t))
    # Fuera quedan los huecos internos (volumen negativo) y los restos diminutos.
    t = t[(vol[e] >= RESTO) | (vol[e] == vol.max())]
    escribir_stl(op["salida"], v, t)

    etapa("Comprobando el STL")
    informe = validar(op["salida"])
    informe.update(
        mallaAbierta=bool(abierta),
        engrosado=engrosados,
        restosBorrados=restos + int(((vol > 0) & (vol < RESTO)).sum()),
        contacto=contacto,
        baseNecesaria=necesaria,
        voxel=round(voxel, 3),
        segundos=round(time.time() - inicio, 1),
    )
    emitir(informe=informe)


try:
    principal()
except ErrorScript as error:
    emitir(error="script", detalle=str(error))
    sys.exit(2)
except (ValueError, MemoryError) as error:
    emitir(error="memoria" if isinstance(error, MemoryError) else str(error))
    sys.exit(2)
