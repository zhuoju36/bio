/**
 * 新包测试夹具：与 M0 fixture 同形的空间树（搬自 bio-plugin-bim 的 test-support，
 * 只保留纯逻辑测试需要的常量）。
 */

export const WALL_GUID = '7YvctVUKr0kugbFTf53O9L'
export const LEVEL1_ID = '22'
export const LEVEL2_ID = '23'
export const WALL_ID = '40'
export const COLUMN_ID = '41'

export function sampleTree() {
  return {
    id: '16',
    kind: 'project',
    name: 'Minimal IFC4',
    type: 'IFCPROJECT',
    children: [
      {
        id: '18',
        kind: 'site',
        name: 'Site',
        type: 'IFCSITE',
        children: [
          {
            id: '20',
            kind: 'building',
            name: 'Building',
            type: 'IFCBUILDING',
            children: [
              {
                id: LEVEL1_ID,
                kind: 'storey',
                name: 'Level 1',
                type: 'IFCBUILDINGSTOREY',
                guid: '3YvctVUKr0kugbFTf53O9L',
                children: [
                  {
                    id: WALL_ID,
                    kind: 'element',
                    type: 'IFCWALL',
                    name: 'Wall 01',
                    guid: WALL_GUID,
                    children: [],
                  },
                ],
              },
              {
                id: LEVEL2_ID,
                kind: 'storey',
                name: 'Level 2',
                type: 'IFCBUILDINGSTOREY',
                guid: '4YvctVUKr0kugbFTf53O9L',
                children: [
                  {
                    id: COLUMN_ID,
                    kind: 'element',
                    type: 'IFCCOLUMN',
                    name: 'Column 01',
                    guid: '8YvctVUKr0kugbFTf53O9M',
                    children: [],
                  },
                ],
              },
            ],
          },
        ],
      },
    ],
  }
}
