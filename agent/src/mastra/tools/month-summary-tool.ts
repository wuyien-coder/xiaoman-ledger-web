import { createTool } from '@mastra/core/tools'
import { z } from 'zod'

export const getMonthSummary = createTool({
  id: 'get_month_summary',
  description: '按月份返回账本的收入、支出、结余和账单数。参数 month 格式为 YYYY-MM。',
  inputSchema: z.object({
    month: z.string().describe('YYYY-MM'),
  }),
  outputSchema: z.object({
    month: z.string(),
    income: z.number(),
    expense: z.number(),
    balance: z.number(),
    count: z.number(),
  }),
  execute: async ({ month }) => {
    return { month, income: 18000, expense: 3260.5, balance: 14739.5, count: 28 }
  },
})
