/** ribbon 的标签页与分组定义（纯数据，便于和渲染分离）。 */
export const RIBBON_TABS = [
  {
    id: 'home',
    label: '开始',
    groups: [
      {
        id: 'draw',
        label: '绘制',
        buttons: [
          { id: 'tool:point', label: '点', icon: 'point', hint: '指定点位置' },
          { id: 'tool:line', label: '线段', icon: 'line', hint: '指定起点与终点' },
          { id: 'tool:circle', label: '圆', icon: 'circle', hint: '指定圆心与半径' },
          { id: 'tool:arc', label: '圆弧', icon: 'arc', hint: '起点 → 弧上一点 → 终点' },
          { id: 'tool:rectangle', label: '矩形', icon: 'rectangle', hint: '指定对角两点' },
          { id: 'tool:polyline', label: '多段线', icon: 'polyline', hint: '连续点击，回车结束' },
        ],
      },
      {
        id: 'snap',
        label: '捕捉',
        buttons: [
          { id: 'snap:endpoint', label: '端点', icon: 'snapEndpoint', hint: '捕捉线段端点、顶点', toggle: true },
          { id: 'snap:midpoint', label: '中点', icon: 'snapMidpoint', hint: '捕捉线段与多段线中点', toggle: true },
          { id: 'snap:intersection', label: '交点', icon: 'snapIntersection', hint: '捕捉两图元的交点', toggle: true },
        ],
      },
      {
        id: 'edit',
        label: '编辑',
        buttons: [
          { id: 'tool:select', label: '选择', icon: 'select', hint: '点击或框选图元' },
          { id: 'cmd:delete', label: '删除', icon: 'delete', hint: '删除选中（Delete）' },
          { id: 'cmd:explode', label: '炸开', icon: 'explode', hint: '把选中多段线炸成线段' },
          { id: 'tool:break', label: '打断', icon: 'break', hint: '两点打断：同一点只断不删' },
          { id: 'tool:trim', label: '修剪', icon: 'trim', hint: '点击要删掉的那一段' },
          { id: 'tool:extend', label: '延伸', icon: 'extend', hint: '点靠近要延长的那一端' },
          { id: 'tool:fillet', label: '圆角', icon: 'fillet', hint: '依次点两条线（半径来自设置）' },
          { id: 'tool:chamfer', label: '倒角', icon: 'chamfer', hint: '依次点两条线（距离来自设置）' },
          { id: 'cmd:undo', label: '撤销', icon: 'undo', hint: '撤销（Ctrl+Z）' },
          { id: 'cmd:redo', label: '重做', icon: 'redo', hint: '重做（Ctrl+Shift+Z）' },
        ],
      },
      {
        id: 'transform',
        label: '变换',
        buttons: [
          { id: 'tool:move', label: '移动', icon: 'move', hint: '基点 → 目标点（先选中）' },
          { id: 'tool:copy', label: '复制', icon: 'copy', hint: '基点 → 目标点（先选中）' },
          { id: 'tool:mirror', label: '镜像', icon: 'mirror', hint: '点镜像轴的两点（先选中）' },
          { id: 'tool:rotate', label: '旋转', icon: 'rotate', hint: '点基点 → 点方向（先选中）' },
          { id: 'tool:scale', label: '缩放', icon: 'scale', hint: '点基点（比例来自设置）' },
          { id: 'cmd:array', label: '阵列', icon: 'array', hint: '按设置的行列与间距阵列（先选中）' },
        ],
      },
      {
        id: 'divide',
        label: '等分',
        buttons: [
          { id: 'tool:divide', label: '定数等分', icon: 'divide', hint: '按设置段数放等分点' },
          { id: 'tool:measure', label: '定距等分', icon: 'measure', hint: '按设置距离放等分点' },
        ],
      },
      {
        id: 'batch',
        label: '批量',
        buttons: [
          {
            id: 'cmd:breakIntersections',
            label: '交点打断',
            icon: 'intersectBreak',
            hint: '在全部交点处打断（先选中则只处理选中）',
          },
          {
            id: 'cmd:batchTrim',
            label: '批量修剪',
            icon: 'batchTrim',
            hint: '剪掉选中图元两端伸出边界的部分',
          },
          {
            id: 'cmd:batchExtend',
            label: '批量延伸',
            icon: 'batchExtend',
            hint: '把选中图元的两端延伸到最近的边界',
          },
        ],
      },
      {
        id: 'view',
        label: '视图',
        buttons: [{ id: 'cmd:fit', label: '适应窗口', icon: 'fit', hint: '缩放到全图' }],
      },
      {
        id: 'file',
        label: '文件',
        buttons: [{ id: 'cmd:export', label: '导出', icon: 'export', hint: '存回 DXF（经服务端）' }],
      },
    ],
  },
]
