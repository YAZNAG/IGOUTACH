/**
 * Réduction d'une image dans le navigateur avant l'envoi.
 *
 * Une photo de téléphone pèse plusieurs mégaoctets : la réduire ici évite
 * d'attendre l'envoi et de buter sur la limite du serveur. Le serveur
 * recompresse de toute façon ; ici on ne fait que dégrossir. Si le fichier
 * ne se décode pas (HEIC sous Chrome, par exemple), il part tel quel et le
 * serveur dira s'il sait le lire.
 */

const COTE_MAX = 1600
const QUALITE = 0.85
/** En dessous, on n'y touche pas : le temps de décodage ne vaut pas le gain. */
const POIDS_SANS_RETOUCHE = 400 * 1024

export const TYPES_IMAGE = 'image/*'

async function decoder(file: File): Promise<ImageBitmap | HTMLImageElement | null> {
  try {
    if ('createImageBitmap' in window) {
      return await createImageBitmap(file, { imageOrientation: 'from-image' } as ImageBitmapOptions)
    }
  } catch {
    /* on tente par <img> */
  }
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file)
    const img = new Image()
    img.onload = () => {
      URL.revokeObjectURL(url)
      resolve(img)
    }
    img.onerror = () => {
      URL.revokeObjectURL(url)
      resolve(null)
    }
    img.src = url
  })
}

/**
 * Renvoie une version réduite du fichier (JPEG, 1 600 px de côté au plus),
 * ou le fichier d'origine s'il est déjà léger ou s'il ne se décode pas.
 */
export async function compresserImage(file: File): Promise<File> {
  if (!file.type.startsWith('image/') && !/\.(heic|heif|avif|bmp|gif)$/i.test(file.name)) return file
  if (file.size <= POIDS_SANS_RETOUCHE && file.type !== 'image/heic' && file.type !== 'image/heif') return file

  const source = await decoder(file)
  if (!source) return file

  const largeur = 'width' in source ? source.width : 0
  const hauteur = 'height' in source ? source.height : 0
  if (largeur === 0 || hauteur === 0) return file

  const ratio = Math.min(1, COTE_MAX / Math.max(largeur, hauteur))
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(largeur * ratio))
  canvas.height = Math.max(1, Math.round(hauteur * ratio))
  const ctx = canvas.getContext('2d')
  if (!ctx) return file
  // Fond blanc : une transparence éventuelle devient blanche en JPEG.
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  ctx.drawImage(source, 0, 0, canvas.width, canvas.height)
  if ('close' in source) source.close()

  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', QUALITE))
  if (!blob || blob.size >= file.size) return file

  const nom = file.name.replace(/\.[^.]+$/, '') + '.jpg'
  return new File([blob], nom, { type: 'image/jpeg', lastModified: Date.now() })
}

/** Plusieurs fichiers, dans l'ordre. */
export async function compresserImages(files: Iterable<File>): Promise<File[]> {
  const sortie: File[] = []
  for (const f of files) sortie.push(await compresserImage(f))
  return sortie
}
