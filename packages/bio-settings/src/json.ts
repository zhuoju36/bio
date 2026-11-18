/**
 * JSON 值的类型。
 *
 * 设置必须只承载 JSON 能无损往返的值：Date / Map / BigInt / 循环引用
 * 在序列化到磁盘再读回时会**静默变形**，而设置页看到的和插件拿到的
 * 就成了两份不同的东西。
 */
export type Json = string | number | boolean | null | Json[] | { [key: string]: Json }
