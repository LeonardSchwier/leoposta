export function contactsFirst<T extends { name: string }>(books: T[]): T[] {
  const isMain = (b: T) => b.name.trim().toLowerCase() === 'contacts'
  return [...books.filter(isMain), ...books.filter((b) => !isMain(b))]
}
