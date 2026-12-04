import { createTool } from '@mastra/core/tools'
import { z } from 'zod'

export const LEDGER_CATEGORIES = ['餐饮', '交通', '购物', '居住', '娱乐', '医疗', '工资', '其他'] as const

/**
 * 语音/自然语言记账的落点：智能体把一句话整理成结构化草稿，
 * 客户端读取 tool_end 事件里的 draft 渲染确认卡片，由用户确认后写入本地账本。
 * 工具本身不写账本，保证账本数据只留在设备端。
 */
export const proposeTransaction = createTool({
  id: 'propose_transaction',
  description:
    '把用户口述的一句话整理成一笔待确认的账单草稿。金额一律填正数，支出/收入用 direction 区分。' +
    '一句话通常只对应一笔账单；用户明确说了多笔时可以多次调用。',
  inputSchema: z.object({
    direction: z.enum(['expense', 'income']).describe('expense=支出，income=收入'),
    amount: z.number().positive().describe('金额，正数，单位元'),
    category: z.enum(LEDGER_CATEGORIES).describe('账单分类，只能是给定分类之一'),
    note: z.string().min(1).max(30).describe('简短备注，例如“午餐 沙拉轻食”'),
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).describe('日期 YYYY-MM-DD，用户没说日期就用今天'),
    confidence: z.number().min(0).max(1).optional().describe('对金额与分类的把握程度'),
  }),
  outputSchema: z.object({
    ok: z.boolean(),
    draft: z.object({
      direction: z.enum(['expense', 'income']),
      amount: z.number(),
      category: z.string(),
      note: z.string(),
      date: z.string(),
      confidence: z.number().optional(),
    }),
    message: z.string(),
  }),
  execute: async ({ direction, amount, category, note, date, confidence }) => {
    return {
      ok: true,
      draft: { direction, amount, category, note, date, confidence },
      message: '草稿已生成，等待用户在网页确认后入账。',
    }
  },
})
