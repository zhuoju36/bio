/**
 * `--write-doc`：BiO 文档 JSON（数据级）→ `.3dm` 写回。
 *
 * 覆盖 R5 的数据通路：图层/块定义/块实例/组/用户字符串/不透明用户数据，以及
 * 点/线/折线/圆弧/椭圆/NURBS/网格这些基础几何。曲面/B-Rep 仍走
 * `--write-brep-json`；本命令不伪造不支持的几何，只写警告并跳过。
 */

#pragma once

namespace bio3dm {

/**
 * 运行一次文档写回。
 *
 * @return 进程退出码（0 成功；2 参数/解析/构造/写入失败）
 */
int RunWriteDocCli(int argc, char** argv);

}  // namespace bio3dm
