type Stamps = Record<string, number>

// "novo" = o Claude terminou de mexer no design depois da última visita.
export function isDocNew(id: string, lastFinishAt: Stamps, lastSeenAt: Stamps): boolean {
  return (lastFinishAt[id] ?? 0) > (lastSeenAt[id] ?? 0)
}

// Selo em todos os cards não distingue nenhum: a grade o esconde.
export function allDocsNew(
  docs: ReadonlyArray<{ id: string }>,
  lastFinishAt: Stamps,
  lastSeenAt: Stamps,
): boolean {
  return docs.length > 0 && docs.every((d) => isDocNew(d.id, lastFinishAt, lastSeenAt))
}
