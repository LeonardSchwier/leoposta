export function batchNote(notes: string[]): string {
  if (notes.length === 0) return ''
  const unique = [...new Set(notes)]
  if (unique.length === 1) return notes.length === 1 ? notes[0] : `${notes[0]} (${notes.length} messages)`
  return unique.join(' · ')
}

export function undoNote(total: number, errors: string[]): string {
  if (errors.length === 0) return total === 1 ? 'Restored' : `${total} messages restored`
  const which = errors.length === total ? '' : ` ${errors.length} of ${total}`
  return `Could not undo${which}: ${errors[0]}`
}
