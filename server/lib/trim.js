export function trimEndChar(str, ch) {
  let end = str.length
  while (end >= ch.length && str.startsWith(ch, end - ch.length)) end -= ch.length
  return str.slice(0, end)
}

export function trimStartChar(str, ch) {
  let start = 0
  while (str.startsWith(ch, start)) start += ch.length
  return str.slice(start)
}
