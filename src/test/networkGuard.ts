/**
 * Workbench tests forbid network writes of case content. The only request allowed is
 * the read-only field dictionary (tag names and aliases, never case values).
 */
export function requestsOtherThanDictionaryRead(calls: readonly unknown[][]): unknown[][] {
  return calls.filter(([url, init]) => {
    const options = (init ?? {}) as RequestInit
    return (
      String(url) !== '/api/fields' ||
      (options.method ?? 'GET').toUpperCase() !== 'GET' ||
      options.body !== undefined
    )
  })
}
