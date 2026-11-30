import { FileSpreadsheet, FileText, Printer } from 'lucide-react'
import { useRef, useState, type TableHTMLAttributes } from 'react'
import { exporterTableau, imprimerTableau } from '@/lib/tableExport'
import { cn } from '@/lib/utils'

interface Props extends TableHTMLAttributes<HTMLTableElement> {
  /** Titre du fichier ; déduit de l'en-tête de la carte ou de la page sinon. */
  titre?: string
  /** Masque la barre d'export (tableau purement technique). */
  sansExport?: boolean
}

/**
 * Un tableau avec sa barre Excel · PDF · Imprimer.
 *
 * Même rendu qu'un `<table>` ordinaire : seule une petite barre d'outils
 * vient au-dessus, à droite. Le fichier reprend ce que le tableau montre,
 * filtres et tri compris ; la colonne des actions est laissée de côté.
 */
export function TableauExportable({ titre, sansExport = false, className, children, ...rest }: Props) {
  const ref = useRef<HTMLTableElement>(null)
  const [enCours, setEnCours] = useState<'xlsx' | 'pdf' | null>(null)
  const [erreur, setErreur] = useState<string | null>(null)

  async function exporter(format: 'xlsx' | 'pdf') {
    if (!ref.current || enCours) return
    setErreur(null)
    setEnCours(format)
    try {
      await exporterTableau(ref.current, format, titre)
    } catch (e) {
      console.error('Export du tableau impossible :', e)
      setErreur("L'export a échoué. Réessayez dans un instant.")
    } finally {
      setEnCours(null)
    }
  }

  const bouton =
    'inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-muted transition-colors hover:bg-bg hover:text-ink disabled:opacity-50'

  return (
    <>
      {!sansExport ? (
        <div className="flex items-center justify-end gap-0.5 px-2 pt-1 print:hidden" data-export="skip">
          {erreur ? <span className="mr-2 text-[11px] text-bad">{erreur}</span> : null}
          <button type="button" className={bouton} onClick={() => exporter('xlsx')} disabled={enCours !== null} title="Télécharger en Excel">
            <FileSpreadsheet className="h-3.5 w-3.5" />
            {enCours === 'xlsx' ? 'Excel…' : 'Excel'}
          </button>
          <button type="button" className={bouton} onClick={() => exporter('pdf')} disabled={enCours !== null} title="Télécharger en PDF">
            <FileText className="h-3.5 w-3.5" />
            {enCours === 'pdf' ? 'PDF…' : 'PDF'}
          </button>
          <button
            type="button"
            className={bouton}
            onClick={() => ref.current && imprimerTableau(ref.current, titre)}
            title="Imprimer le tableau"
          >
            <Printer className="h-3.5 w-3.5" />
            Imprimer
          </button>
        </div>
      ) : null}
      <table ref={ref} className={cn('w-full text-sm', className)} {...rest}>
        {children}
      </table>
    </>
  )
}
