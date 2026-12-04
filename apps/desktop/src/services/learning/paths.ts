export const safeSlug = (text: string, max = 40): string => {
  const cleaned = text
    .trim()
    .toLowerCase()
    .replace(/[\\/:*?"<>|\s]+/g, '-')
    .replace(/^-+|-+$/g, '')
  return (cleaned || 'book').slice(0, max)
}
