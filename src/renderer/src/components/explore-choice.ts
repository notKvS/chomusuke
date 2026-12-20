// What Explore starts from: the device's country for a chart with none of its own, and the tab the user left on.
import { COUNTRIES } from '../../../shared/regions.ts'
import type { ChartRegion, SourceCategory } from '../../../shared/types.ts'

/** The region subtag of a locale, lower case: "en-IN" and "hi_IN" give "in"; "en" gives "". */
export function regionOf(locale: string): string {
  return /^[a-z]{2,3}[-_]([a-z]{2})\b/i.exec(locale)?.[1].toLowerCase() ?? ''
}

/** The country a chart should start from; undefined keeps the one it already has (Settings), or none if unknown. */
export function defaultRegion(region: ChartRegion, deviceCountry: string): string | undefined {
  if (region.current) return undefined
  return COUNTRIES.some(c => c.code === deviceCountry) ? deviceCountry : undefined
}

/**
 * What to ask again when a chart failed for the device's country: worldwide if the chart has it, else the plugin's
 * own setting (region undefined). Nothing when the country was picked by the user: that error is shown as it is.
 */
export function retryRegion(region: ChartRegion, fromDevice: boolean): { region: string | undefined } | undefined {
  if (!fromDevice) return undefined
  return { region: region.worldwide ? '' : undefined }
}

/** The tab to open: the saved one if the chart still has it (or its renamed successor), else the first. */
export function storedCategory(
  sourceId: string,
  categories: SourceCategory[],
  storage: Pick<Storage, 'getItem'>,
  aliases: Record<string, string> = {}
): string {
  const saved = storage.getItem(`chomusuke.category.${sourceId}`) ?? ''
  const has = (id: string) => categories.some(c => c.id === id)
  if (has(saved)) return saved
  const renamed = Object.hasOwn(aliases, saved) ? aliases[saved] : ''
  return has(renamed) ? renamed : (categories[0]?.id ?? '')
}
