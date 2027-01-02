/** 光伏方案摘要插件的客户端词条（命名空间 `pv-study`）。 */
import { registerCatalog } from '@building-in-one/bio-i18n'

export const pvStudyMessages = {
  'zh-CN': {
    'pv.study.tab-title': '光伏',
    'pv.study.command.summary': '方案摘要',
    'pv.study.panel-title': '方案摘要',
    'pv.study.heading': '光伏方案摘要',
    'pv.study.waiting': '等待有效光伏项目载入…',
    'pv.study.no-service': '光伏项目服务未就绪：需要同配置的 bio-plugin-pv-layout。',
    'pv.study.roofs': '屋面数',
    'pv.study.arrays': '阵列块',
    'pv.study.modules': '组件数',
    'pv.study.capacity': '直流容量',
    'pv.study.module-area': '组件面积',
    'pv.study.unit-kwp': 'kWp',
    'pv.study.unit-m2': 'm²',
    'pv.study.note': 'M0 只显示布置摘要；气象、遮挡与发电量在 M1 接入。',
  },
  'en-US': {
    'pv.study.tab-title': 'PV',
    'pv.study.command.summary': 'Scheme summary',
    'pv.study.panel-title': 'Scheme summary',
    'pv.study.heading': 'PV scheme summary',
    'pv.study.waiting': 'Waiting for a valid PV project…',
    'pv.study.no-service': 'PV project service is not ready: bio-plugin-pv-layout must be in this profile.',
    'pv.study.roofs': 'Roofs',
    'pv.study.arrays': 'Array blocks',
    'pv.study.modules': 'Modules',
    'pv.study.capacity': 'DC capacity',
    'pv.study.module-area': 'Module area',
    'pv.study.unit-kwp': 'kWp',
    'pv.study.unit-m2': 'm²',
    'pv.study.note': 'M0 shows layout summary only; weather, shading and yield arrive in M1.',
  },
}

registerCatalog('pv-study', pvStudyMessages)
