/**
 * Canal consola (M1): la plataforma es agnóstica al canal; este canal
 * entrega los documentos por terminal y permite programar fallos para las
 * pruebas de aceptación (caso 14 de §11.1). El adaptador WhatsApp
 * (Baileys/Meta Cloud API, donante KlientIA) se agrega en M4 sin tocar
 * el núcleo.
 */
import type { CanalEntrega, DocumentoEntrega } from '../entrega/entrega';
import type { Solicitud } from '../nucleo/modelo';

export class CanalConsola implements CanalEntrega {
  readonly nombre = 'consola';
  private fallosProgramados = 0;

  /** Solo para pruebas: hace fallar las próximas N entregas. */
  programarFallos(n: number): void {
    this.fallosProgramados = n;
  }

  async entregar(s: Solicitud, documentos: DocumentoEntrega[]): Promise<void> {
    if (this.fallosProgramados > 0) {
      this.fallosProgramados--;
      throw new Error('ENTREGA_SIMULADA_FALLIDA');
    }
    console.log(
      `\n📦 [entrega:${this.nombre}] solicitud ${s.id} → ${s.receptor.email} (${s.receptor.rfc})`
    );
    for (const d of documentos) {
      console.log(`   · ${d.nombre} (${d.contenido.byteLength} bytes)`);
    }
  }
}
