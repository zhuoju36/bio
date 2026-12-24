/**
 * 测试用结构文档夹具。
 *
 * 显式编组：6011（4 框架）、6012（2 框架，与 6011 共享 1 根）、6013（仅非框架）、
 * 6015（空）、6016（1 框架 + 1 非框架）；6014 是 resolved 楼层，不应被列出。
 */

export function createFixtureDocument() {
  const joints = [
    { id: 1, coords: [0, 0, 0] },
    { id: 2, coords: [0, 0, 3] },
    { id: 3, coords: [2, 0, 0] },
    { id: 4, coords: [2, 0, 3] },
    { id: 5, coords: [0, 2, 0] },
    { id: 6, coords: [0, 2, 3] },
    { id: 7, coords: [5, 5, 0] },
    { id: 8, coords: [5, 5, 6] },
    { id: 9, coords: [8, 0, 10] },
    { id: 10, coords: [8, 0, 13] },
    { id: 11, coords: [12, 0, 0] },
    { id: 12, coords: [12, 0, 3] },
  ]
  const frameSections = [
    {
      id: 'sec-1',
      name: '箱柱500x500',
      family: 'frame',
      kind: 'uniform',
      parts: [{ id: 'part-1', shape: 'box', width: 0.5, height: 0.5 }],
    },
    {
      id: 'sec-2',
      name: 'RC柱700x900',
      family: 'frame',
      kind: 'uniform',
      parts: [{ id: 'part-2', shape: 'rect', width: 0.7, height: 0.9 }],
    },
  ]
  const groups = [
    { id: 6011, kind: 'group', name: '钢柱', membership: 'explicit' },
    { id: 6012, kind: 'group', name: '桁架', membership: 'explicit' },
    { id: 6013, kind: 'group', name: '非框架组', membership: 'explicit' },
    { id: 6014, kind: 'storey', name: '1F', membership: 'resolved' },
    { id: 6015, kind: 'group', name: '空编组', membership: 'explicit' },
    { id: 6016, kind: 'group', name: '混合组', membership: 'explicit' },
  ]
  const frame = (id, joints, groupIds, sectionId = 'sec-1') => ({
    id,
    kind: 'frame',
    sectionId,
    joints,
    groupIds,
  })
  const members = [
    frame(101, [1, 2], [6011]),
    frame(102, [3, 4], [6011]),
    frame(103, [5, 6], [6012]),
    frame(104, [7, 8], [6011, 6012]),
    { id: 105, kind: 'surface', sectionId: 'sec-1', joints: [1, 3], groupIds: [6013] },
    frame(106, [9, 10], [6014]),
    frame(107, [11, 12], [6011], 'sec-2'),
    frame(108, [1, 2], [6016]),
    { id: 109, kind: 'surface', sectionId: 'sec-1', joints: [3, 4], groupIds: [6016] },
  ]
  return {
    formatVersion: 9,
    units: 'SI',
    name: '测试工程',
    joints,
    frameSections,
    members,
    groups,
  }
}

/** 4 个显式编组（每组 1 根框架），用于动态表格/外轮廓测试。 */
export function createFourGroupDocument() {
  const joints = []
  const members = []
  const groups = []
  for (let index = 0; index < 4; index += 1) {
    const base = index * 10
    const z = index * 10
    joints.push(
      { id: base + 1, coords: [0, index * 3, z] },
      { id: base + 2, coords: [2, index * 3, z] },
    )
    groups.push({
      id: 7000 + index,
      kind: 'group',
      name: `编组${index + 1}`,
      membership: 'explicit',
    })
    members.push({
      id: 9000 + index,
      kind: 'frame',
      sectionId: 'sec-box',
      joints: [base + 1, base + 2],
      groupIds: [7000 + index],
    })
  }
  return {
    formatVersion: 9,
    units: 'SI',
    name: '四组工程',
    joints,
    frameSections: [
      {
        id: 'sec-box',
        name: '箱杆400x400',
        family: 'frame',
        kind: 'uniform',
        parts: [{ id: 'part-1', shape: 'box', width: 0.4, height: 0.4 }],
      },
    ],
    members,
    groups,
  }
}

/** `count` 个显式编组（每组 1 根竖杆），用于 4+ 行统计表测试。 */
export function createManyGroupDocument(count) {
  const joints = []
  const members = []
  const groups = []
  for (let index = 0; index < count; index += 1) {
    const base = index * 10
    joints.push(
      { id: base + 1, coords: [index * 2, 0, 0] },
      { id: base + 2, coords: [index * 2, 0, 3] },
    )
    groups.push({
      id: 8000 + index,
      kind: 'group',
      name: `层${index + 1}`,
      membership: 'explicit',
    })
    members.push({
      id: 9500 + index,
      kind: 'frame',
      sectionId: 'sec-box',
      joints: [base + 1, base + 2],
      groupIds: [8000 + index],
    })
  }
  return {
    formatVersion: 9,
    units: 'SI',
    name: '多组工程',
    joints,
    frameSections: [
      {
        id: 'sec-box',
        name: '箱杆400x400',
        family: 'frame',
        kind: 'uniform',
        parts: [{ id: 'part-1', shape: 'box', width: 0.4, height: 0.4 }],
      },
    ],
    members,
    groups,
  }
}
