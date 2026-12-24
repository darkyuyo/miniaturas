"""Vuelve a abrir el STL desde el disco y comprueba que se puede imprimir."""
import numpy as np

from malla import componentes, leer_stl, volumenes


def validar(ruta):
    v, t = leer_stl(ruta)
    n = len(v)
    dirigidas = np.concatenate([t[:, [0, 1]], t[:, [1, 2]], t[:, [2, 0]]])
    a, b = dirigidas.min(1), dirigidas.max(1)
    _, inv, usos = np.unique(a * n + b, return_inverse=True, return_counts=True)
    sentido = np.bincount(inv.reshape(-1), np.where(dirigidas[:, 0] == a, 1, -1))
    etiquetas = componentes(n, t)
    piezas = []
    for i, vol in enumerate(np.bincount(etiquetas, volumenes(v, t))):
        p = v[np.unique(t[etiquetas == i])]
        piezas.append({"volumen": float(vol), "centro": p.mean(0).tolist(), "tamano": np.ptp(p, axis=0).tolist()})
    piezas.sort(key=lambda p: -p["volumen"])
    return {
        "triangulos": len(t),
        "bordesAbiertos": int((usos == 1).sum()),
        "aristasMalas": int((usos > 2).sum()),
        "aristasInvertidas": int(((usos == 2) & (sentido != 0)).sum()),
        "degenerados": int(((t[:, 0] == t[:, 1]) | (t[:, 1] == t[:, 2]) | (t[:, 0] == t[:, 2])).sum()),
        "volumen": sum(p["volumen"] for p in piezas),
        "tamano": np.ptp(v, axis=0).tolist(),
        "piezas": piezas,
    }
