import { api, ensureCsrfCookie } from './api'

/**
 * Export et impression d'un tableau tel qu'il est affiché.
 *
 * Le fichier reprend exactement ce que l'écran montre : filtres, tri et
 * recherche compris. Les colonnes d'actions (boutons) sont laissées de côté,
 * et les champs de saisie donnent leur valeur.
 */

export interface TableauExtrait {
  titre: string
  entetes: string[]
  lignes: string[][]
}

/** Une colonne de boutons n'a rien à faire dans un fichier. */
function colonneDAction(th: HTMLTableCellElement): boolean {
  const texte = th.textContent?.trim().toLowerCase() ?? ''
  if (th.dataset.export === 'skip') return true
  return texte === '' || texte === 'actions' || texte === 'action'
}

/** Le texte d'une cellule, champs de saisie compris. */
function texteDeCellule(cellule: Element): string {
  const clone = cellule.cloneNode(true) as HTMLElement
  // Les valeurs saisies ne sont pas dans le texte : on les recopie.
  cellule.querySelectorAll('input, select, textarea').forEach((champ, i) => {
    const copie = clone.querySelectorAll('input, select, textarea')[i]
    if (!copie) return
    let valeur = ''
    if (champ instanceof HTMLSelectElement) valeur = champ.selectedOptions[0]?.textContent ?? champ.value
    else if (champ instanceof HTMLInputElement) valeur = champ.type === 'checkbox' ? (champ.checked ? 'Oui' : 'Non') : champ.value
    else if (champ instanceof HTMLTextAreaElement) valeur = champ.value
    copie.replaceWith(document.createTextNode(valeur))
  })
  clone.querySelectorAll('button, svg').forEach((n) => n.remove())
  return (clone.textContent ?? '').replace(/\s+/g, ' ').trim()
}

/** Le titre le plus proche du tableau : en-tête de la carte, sinon celui de la page. */
export function titreDuTableau(table: HTMLTableElement): string {
  let noeud: HTMLElement | null = table.parentElement
  while (noeud && noeud !== document.body) {
    const titre = noeud.querySelector('h2, h3, h1')
    if (titre?.textContent?.trim()) return titre.textContent.trim()
    noeud = noeud.parentElement
  }
  return document.querySelector('h1')?.textContent?.trim() || document.title || 'Tableau'
}

export function extraireTableau(table: HTMLTableElement, titre?: string): TableauExtrait {
  const ths = Array.from(table.querySelectorAll<HTMLTableCellElement>('thead th'))
  const gardees = ths.map((th) => !colonneDAction(th))
  const entetes = ths.filter((_, i) => gardees[i]).map((th) => th.textContent?.replace(/\s+/g, ' ').trim() ?? '')

  const lignes: string[][] = []
  table.querySelectorAll('tbody tr, tfoot tr').forEach((tr) => {
    const cellules = Array.from(tr.children).filter((c) => c.tagName === 'TD' || c.tagName === 'TH')
    // Une ligne « Aucun élément » tient sur une seule cellule fusionnée : on la laisse.
    if (cellules.length === 1 && Number((cellules[0] as HTMLTableCellElement).colSpan) > 1) return
    const valeurs: string[] = []
    let colonne = 0
    for (const cellule of cellules) {
      const span = Number((cellule as HTMLTableCellElement).colSpan) || 1
      const texte = texteDeCellule(cellule)
      for (let k = 0; k < span; k++) {
        if (gardees[colonne] ?? true) valeurs.push(k === 0 ? texte : '')
        colonne++
      }
    }
    if (valeurs.some((v) => v !== '')) lignes.push(valeurs)
  })

  return { titre: titre ?? titreDuTableau(table), entetes, lignes }
}

/** Envoie le tableau au serveur qui rend le fichier (Excel ou PDF). */
export async function exporterTableau(table: HTMLTableElement, format: 'xlsx' | 'pdf', titre?: string): Promise<void> {
  const extrait = extraireTableau(table, titre)
  await ensureCsrfCookie()
  const response = await api.post<Blob>(
    '/exports/table',
    { title: extrait.titre, headings: extrait.entetes, rows: extrait.lignes, format, landscape: extrait.entetes.length > 5 },
    { responseType: 'blob' },
  )
  const nom = `IGOUTECH_${extrait.titre.replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '').slice(0, 60) || 'tableau'}.${format}`
  const url = URL.createObjectURL(response.data)
  const lien = document.createElement('a')
  lien.href = url
  lien.download = nom
  document.body.appendChild(lien)
  lien.click()
  lien.remove()
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}

function echapper(texte: string): string {
  return texte.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] ?? c)
}

/**
 * Ouvre le tableau dans une fenêtre d'impression : le navigateur rend le
 * texte (arabe compris) et l'utilisateur imprime ou enregistre en PDF.
 */
export function imprimerTableau(table: HTMLTableElement, titre?: string): void {
  const extrait = extraireTableau(table, titre)
  const fenetre = window.open('', '_blank', 'width=1100,height=800')
  if (!fenetre) {
    window.alert("Le navigateur a bloqué la fenêtre d'impression : autorisez les fenêtres surgissantes pour ce site.")
    return
  }
  const date = new Date().toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' })
  const numerique = (v: string) => /^[−-]?[\d\s .,]+(\s?(DH|MAD|%))?$/.test(v) && v !== ''
  const html = `<!doctype html><html lang="fr"><head><meta charset="utf-8"><title>${echapper(extrait.titre)}</title>
<style>
  @page { margin: 12mm; }
  body { font-family: Arial, Helvetica, sans-serif; color: #141414; font-size: 11px; margin: 0; }
  .entete { display: flex; justify-content: space-between; align-items: baseline; border-bottom: 2px solid #141414; padding-bottom: 6px; margin-bottom: 10px; }
  .societe { font-weight: 700; font-size: 14px; letter-spacing: .5px; }
  .titre { font-size: 15px; font-weight: 700; margin: 0; }
  .meta { color: #666; font-size: 10px; }
  table { width: 100%; border-collapse: collapse; }
  th { text-align: left; background: #f1f2f4; border-bottom: 1px solid #999; padding: 5px 6px; font-size: 10px; text-transform: uppercase; letter-spacing: .3px; }
  td { padding: 4px 6px; border-bottom: 1px solid #e4e5e8; vertical-align: top; }
  tr:nth-child(even) td { background: #fafafa; }
  td.num, th.num { text-align: right; white-space: nowrap; font-variant-numeric: tabular-nums; }
  tfoot td { font-weight: 700; border-top: 2px solid #999; }
  .pied { margin-top: 10px; color: #666; font-size: 10px; display: flex; justify-content: space-between; }
</style></head><body>
<div class="entete"><div><p class="titre">${echapper(extrait.titre)}</p><div class="meta">${extrait.lignes.length} ligne(s) · édité le ${echapper(date)}</div></div><div class="societe">IGOUTECH</div></div>
<table><thead><tr>${extrait.entetes.map((e, i) => `<th class="${extrait.lignes.every((l) => !l[i] || numerique(l[i])) && extrait.lignes.length > 0 ? 'num' : ''}">${echapper(e)}</th>`).join('')}</tr></thead>
<tbody>${extrait.lignes.map((l) => `<tr>${l.map((v) => `<td class="${numerique(v) ? 'num' : ''}">${echapper(v)}</td>`).join('')}</tr>`).join('')}</tbody></table>
<div class="pied"><span>IGOUTECH — gestion de stock</span><span>${echapper(date)}</span></div>
<script>window.addEventListener('load', function () { setTimeout(function () { window.focus(); window.print(); }, 150); });</script>
</body></html>`
  // La page est servie depuis un blob : pas d'écriture directe dans le
  // document, et le contenu est entièrement échappé ci-dessus.
  const url = URL.createObjectURL(new Blob([html], { type: 'text/html;charset=utf-8' }))
  fenetre.location.href = url
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}
