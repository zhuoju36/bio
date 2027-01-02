/** 工程量统计客户端访问 i18n 的唯一入口（先注册词条，再导出 `t`）。 */
import './messages.js'

export {
  getLocale,
  registerCatalog,
  setLocale,
  subscribeLocale,
  t,
  translate,
} from '@building-in-one/bio-i18n'
