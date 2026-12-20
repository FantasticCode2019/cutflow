import { version } from '../../package.json'
import { editParameters } from '../core/editParameters'
import { effectParameters } from '../core/effectParameters'
import { creativeParameters } from './creativeParameters'
import { taskParameters } from './taskParameters'
import { invalid } from './io'
export { stepKinds } from '../core/editParameters'

const catalog = {
  step: editParameters,
  task: taskParameters,
  creative: creativeParameters,
  effect: effectParameters,
}
export const parameterSections = Object.keys(catalog) as (keyof typeof catalog)[]
const metadata = {
  protocol: 1,
  appVersion: version,
  schemaDialect: 'https://json-schema.org/draft/2020-12/schema',
}

export function parameterCatalog(section?: unknown, name?: unknown) {
  if (section !== undefined && (typeof section !== 'string' || !Object.hasOwn(catalog, section)))
    invalid('section 仅支持 ' + parameterSections.join('、'), 'section')
  const selected = section as keyof typeof catalog | undefined
  if (name !== undefined) {
    if (!selected) invalid('按名称查询时请先指定 section', 'section')
    const definitions = catalog[selected]
    if (typeof name !== 'string' || !Object.hasOwn(definitions, name))
      invalid('未找到 ' + selected + ' 参数定义，请先查询该分类的目录', 'name')
    return { ...metadata, section: selected, name, ...definitions[name] }
  }
  const entries = (selected ? [selected] : parameterSections).flatMap((category) =>
    Object.entries(catalog[category]).map(([name, { title, minProjectVersion }]) => ({
      section: category,
      name,
      title,
      minProjectVersion,
    })),
  )
  return { ...metadata, sections: parameterSections, entries }
}
