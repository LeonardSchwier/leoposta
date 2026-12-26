const SIDE = 256
const MAX_LENGTH = 40_000

function draw(image: ImageBitmap, side: number, quality: number): string {
  const scale = Math.min(1, side / Math.max(image.width, image.height))
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(image.width * scale))
  canvas.height = Math.max(1, Math.round(image.height * scale))
  const context = canvas.getContext('2d')
  if (!context) throw new Error('This picture cannot be read')
  context.fillStyle = '#fff'
  context.fillRect(0, 0, canvas.width, canvas.height)
  context.drawImage(image, 0, 0, canvas.width, canvas.height)
  return canvas.toDataURL('image/jpeg', quality)
}

export async function contactPhoto(file: File): Promise<string> {
  const image = await createImageBitmap(file)
  try {
    let side = SIDE
    let quality = 0.85
    let data = draw(image, side, quality)
    while (data.length > MAX_LENGTH && side > 64) {
      side = Math.round(side * 0.8)
      quality = Math.max(0.6, quality - 0.05)
      data = draw(image, side, quality)
    }
    return data
  } finally {
    image.close()
  }
}
