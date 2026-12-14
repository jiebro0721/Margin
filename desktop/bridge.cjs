'use strict'

const {connect, normalizeCode, validRequest, shape, PROTOCOL} = require('../bridge/ipc.cjs')

// No connection pooling or automatic retries. One window owns exactly one live DSH channel.
function createBridge() {
  let channel, sessionId, disposed = false, pending = Promise.resolve()
  const status = () => sessionId ? {connected: true, sessionId} : {connected: false}
  const failure = (code, error) => ({ok: false, ...status(), code, error})
  function close() {
    channel?.close()
    channel = undefined
    sessionId = undefined
  }
  async function execute(request) {
    if (disposed) return failure('DISCONNECTED', '窗口已关闭。')
    const action = request?.action
    if (action === 'disconnect') {
      close()
      return {ok: true, ...status()}
    }
    if (action === 'pair') {
      const code = normalizeCode(request.code)
      if (!code || !shape(request, ['action', 'code'])) return failure('INVALID_CODE', '请输入 /margin-pair 显示的 16 位配对码。')
      if (channel) return failure('CONNECTED', '请先断开当前会话。')
      const current = connect(code, () => { if (channel === current) close() })
      channel = current
      request = {action, protocol: PROTOCOL}
    } else if (!validRequest(request)) {
      return failure('VALIDATION_FAILED', '请检查任务范围、对象标识、文档版本和内容大小。')
    }
    if (!channel) return action === 'status' ? {ok: true, ...status()} : failure('DISCONNECTED', '请先配对 DSH 原会话。')
    const current = channel
    const reply = await current.request(request)
    if (disposed || current !== channel) return failure('DISCONNECTED', '连接已结束。')
    if (action === 'pair' && reply?.ok && typeof reply.sessionId === 'string' && reply.sessionId) sessionId = reply.sessionId
    if (!sessionId || reply.sessionId !== sessionId || reply.connected !== true || typeof reply.ok !== 'boolean') {
      close()
      return failure('DISCONNECTED', '原会话不可用，请在 DSH 中重新配对。')
    }
    return reply
  }
  return {
    run(input) {
      let request
      try { request = structuredClone(input) } catch { return Promise.resolve(failure('VALIDATION_FAILED', '请求格式无效。')) }
      // Serialize requests so two polls cannot consume each other's responses.
      pending = pending.then(() => execute(request)).catch(() => {
        close()
        if (request?.action === 'pair') return failure('PAIR_FAILED', '配对码无效、已使用或过期，请在 DSH 输入 /margin-pair 获取新码。')
        if (request?.action === 'send') return failure('UNKNOWN', '连接中断，任务交付情况不明。请先在原会话核对，避免重复发送。')
        return failure('DISCONNECTED', '与 DSH 的连接已中断，请重新配对。')
      })
      return pending
    },
    dispose() { disposed = true; close() },
  }
}

module.exports = {createBridge}
