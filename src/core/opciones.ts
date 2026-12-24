export interface OpcionesStl {
  /** Milímetros de los pies al punto más alto, o a la cabeza si se marcó. */
  altura: number;
  /** Altura marcada de la cabeza, como fracción del total. */
  cabeza?: number;
  /** Grados; positivo inclina hacia delante. */
  inclinacion: number;
  /** Diámetro de la base en mm, o 0 si va sin base. */
  base: number;
  grosorMinimo: number;
  /** Engrosa también los detalles pegados al cuerpo. */
  estricto: boolean;
}

export const OPCIONES_STL: OpcionesStl = { altura: 32, inclinacion: 0, base: 25, grosorMinimo: 0.8, estricto: false };
