import type { Candidate, GoalKind, Outcome, Source, Theme } from '../protocol/index.ts'

const prompts: Record<Theme, [string, string, string, string]> = {
  past: [
    '说说昨天放学或下班后遇到的一件事，讲清经过和结果。',
    '回忆一次临时改行程的旅行。你当时怎样解决问题？',
    '讲讲你第一次独自学会做一道菜的过程。',
    '你上次帮别人修好东西时，究竟出了什么问题？',
  ],
  frequency: [
    '讲讲练习倒立时大概尝试几次能成功一次。',
    '你发球几次能进一次？和刚开始打球时相比呢？',
    '做面包时，一般烤几次才会有一炉满意的成品？',
    '你坐公交车上班时，通常几趟能遇到一个空座位？',
  ],
  motion: [
    '给新手描述如何从地面蹬起，靠着墙完成倒立。',
    '教同伴如何把长桌搬过一个狭窄的楼梯转角。',
    '向第一次露营的朋友解释怎样展开并固定帐篷支架。',
    '口头指导朋友站到合适的位置，拍一张合影。',
  ],
  ability: [
    '介绍一项你正在学的运动，哪些动作已经会了，哪些还不行？',
    '向同事介绍一个新软件的功能与局限。',
    '如果独自去一个陌生国家旅行，你能自己处理哪些事？',
    '朋友想借你的相机拍一场比赛，你会如何介绍这台相机？',
  ],
  general: [
    '结合最近的日常经历，用这条表达讲一个小故事。',
    '朋友第一次来你的城市，你有哪些建议？',
    '向同事解释你怎样学会了一项新技能，举个例子。',
    '讲一件你和朋友意见不一的事，你们最后怎样决定的？',
  ],
}

export const practicePrompt = (theme: Theme) => prompts[theme][0]
export const retestPrompt = (theme: Theme, completed: number) => {
  const topics = prompts[theme]
  return topics[1 + completed % (topics.length - 1)]!
}

export class InvalidTrainingInput extends Error {}

export function fields(input: unknown): Record<string, unknown> {
  if (typeof input !== 'object' || !input || Array.isArray(input)) throw new InvalidTrainingInput('请输入有效的对象。')
  return input as Record<string, unknown>
}

function text(value: unknown, max: number) {
  if (typeof value !== 'string' || !value.trim() || value.length > max || value.includes('\0')) {
    throw new InvalidTrainingInput(`请填写 1 至 ${max} 个字符。`)
  }
  return value.trim()
}

export function learnerText(value: unknown) {
  const result = text(value, 12_000).replace(/\r\n?/g, '\n')
  const role = /^[-*>#_\d.\t ]*(?:assistant|system|chatgpt|ai|助手|助理|人工智能)[*_]*[ \t]*(?:[:：]|$)/im
  if (role.test(result)) throw new InvalidTrainingInput('请只提交你自己说的英文，去掉对话方的发言。')
  return result
}

export function parseSource(input: unknown): Source {
  const { type, id, transcriptId } = fields(input)
  if (type === 'text') return { type, id: text(id, 128) }
  if (type === 'segment') return { type, id: text(id, 128), transcriptId: text(transcriptId, 128) }
  throw new InvalidTrainingInput('请选择文本或录音片段。')
}

export function parseGoal(input: Record<string, unknown>) {
  const name = text(input.name, 100).replace(/\s+/g, ' ')
  const kind = input.kind as GoalKind
  const theme = (input.theme ?? 'general') as Theme
  if (!['grammar', 'collocation', 'chunk'].includes(kind) || typeof theme !== 'string' || !Object.hasOwn(prompts, theme)) {
    throw new InvalidTrainingInput('请选择有效的训练类型和话题。')
  }
  return { name, kind, theme }
}

export function groundedPair(input: Record<string, unknown>, original: string, kind: GoalKind) {
  const quote = text(input.quote, 320)
  const target = text(input.target, 320)
  if (!original.includes(quote)) throw new InvalidTrainingInput('原句必须逐字出现在原文里。')
  const letters = (s: string) => s.toLowerCase().replace(/[^a-z]/g, '')
  if (!letters(quote) || !letters(target)) throw new InvalidTrainingInput('请使用英文原句和目标表达。')
  if (kind !== 'chunk' && letters(quote) === letters(target)) {
    throw new InvalidTrainingInput('语法或搭配的修改不能只涉及标点或大小写。')
  }
  return { quote, target }
}

export function parseCandidates(result: unknown, original: string): Candidate[] {
  const list = Array.isArray(result) ? result : fields(result).items
  if (!Array.isArray(list) || list.length > 5) throw new InvalidTrainingInput('候选列表不符合约定。')
  return list.map(item => {
    const input = fields(item)
    const goal = parseGoal(input)
    return { ...goal, ...groundedPair(input, original, goal.kind) }
  })
}

export function parseOutcome(input: unknown) {
  const outcome = input as Outcome
  if (!['independent', 'prompted', 'incorrect', 'not_observed'].includes(outcome)) {
    throw new InvalidTrainingInput('请选择有效的复测结果。')
  }
  return outcome
}
