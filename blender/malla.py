"""Utilidades de malla con numpy. No dependen de Blender."""
import numpy as np

_TRI = np.dtype([("normal", "<f4", 3), ("v", "<f4", (3, 3)), ("attr", "<u2")])


def componentes(n, tris):
    """Etiqueta de componente de cada triángulo, uniendo los que comparten vértices."""
    padre = np.arange(n)
    a = np.concatenate([tris[:, 0], tris[:, 1]])
    b = np.concatenate([tris[:, 1], tris[:, 2]])
    while True:
        previo = padre.copy()
        menor = np.minimum(padre[a], padre[b])
        np.minimum.at(padre, padre[a], menor)
        np.minimum.at(padre, padre[b], menor)
        padre = padre[padre]
        if np.array_equal(previo, padre):
            return np.unique(padre[tris[:, 0]], return_inverse=True)[1].reshape(-1)


def volumenes(v, tris):
    """Volumen con signo que aporta cada triángulo."""
    p = v[tris].astype(np.float64)
    return np.einsum("ij,ij->i", p[:, 0], np.cross(p[:, 1], p[:, 2])) / 6


def escribir_stl(ruta, v, tris):
    p = v[tris].astype(np.float32)
    datos = np.zeros(len(tris), _TRI)
    n = np.cross(p[:, 1] - p[:, 0], p[:, 2] - p[:, 0])
    largo = np.linalg.norm(n, axis=1, keepdims=True)
    datos["normal"] = np.divide(n, largo, out=np.zeros_like(n), where=largo > 0)
    datos["v"] = p
    with open(ruta, "wb") as f:
        f.write(b"Miniaturas (mm)".ljust(80, b" "))
        f.write(np.uint32(len(tris)).tobytes())
        f.write(datos.tobytes())


def leer_stl(ruta):
    with open(ruta, "rb") as f:
        f.seek(80)
        n = int(np.frombuffer(f.read(4), "<u4")[0])
        datos = np.frombuffer(f.read(), _TRI)
    if len(datos) != n:
        raise ValueError("El STL está truncado")
    v, inv = np.unique(datos["v"].reshape(-1, 3), axis=0, return_inverse=True)
    return v, inv.reshape(-1, 3)
