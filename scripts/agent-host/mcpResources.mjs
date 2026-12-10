// ============ MCP Resources（3.9.0）============
//
// 把 yfe:// 资源映射到宿主 → 页面的两个内部只读工具：
//   · yfe_mcp_list_resources
//   · yfe_mcp_read_resource
// 这两个工具**不在** BRIDGE_TOOLS 中，外部只通过 resources/* 看到资源，
// 不会在 tools/list 里发现内部实现名。

export const RESOURCE_TEMPLATES = [
  {
    uriTemplate: 'yfe://project/{projectId}/bible',
    name: '设定圣经',
    description: '作品信息、分卷、世界设定与设定卡概览（只在当前打开且已授权的项目上可用）。',
    mimeType: 'text/markdown',
  },
  {
    uriTemplate: 'yfe://project/{projectId}/characters',
    name: '角色档案',
    description: '角色卡与角色关系（排除 D 级、内部字段与疑似密钥字段）。',
    mimeType: 'text/markdown',
  },
  {
    uriTemplate: 'yfe://project/{projectId}/foreshadows',
    name: '伏笔追踪',
    description: '伏笔条目与状态（排除 D 级）。',
    mimeType: 'text/markdown',
  },
  {
    uriTemplate: 'yfe://project/{projectId}/chapter/{chapterId}',
    name: '章节正文',
    description: '单个章节的已保存正文；过长时明确标注截断。',
    mimeType: 'text/markdown',
  },
]

export const RESOURCE_ERROR = {
  notFound: -32002,
  server: -32000,
}

function failure(code, message) {
  const error = new Error(message)
  error.code = code
  return error
}

/**
 * @param {object} deps
 * @param {(tool:string,args:object)=>Promise<any>} deps.invokeInternal 走宿主 handleCall 的内部只读工具
 */
export function createResourcesLayer({ invokeInternal }) {
  async function list() {
    const value = await invokeInternal('yfe_mcp_list_resources', {})
    return Array.isArray(value?.resources) ? value.resources : []
  }

  async function read(uri) {
    if (typeof uri !== 'string' || !uri.trim() || uri.length > 512) {
      throw failure('BAD_REQUEST', '资源 URI 不合法（必须是非空字符串，长度不超过 512）。')
    }
    const value = await invokeInternal('yfe_mcp_read_resource', { uri })
    if (!value || typeof value.text !== 'string') throw failure('INTERNAL', '资源内容为空。')
    return {
      uri: typeof value.uri === 'string' && value.uri ? value.uri : uri,
      mimeType: typeof value.mimeType === 'string' && value.mimeType ? value.mimeType : 'text/markdown',
      text: value.text,
    }
  }

  return { list, read, templates: () => RESOURCE_TEMPLATES }
}

/** JSON-RPC 错误回复：未知/越权/不存在的资源统一按 -32002；宿主级失败按 -32000。 */
export function resourceErrorReply(id, error) {
  const code = error?.code
  const message = String(error?.message || error || '资源读取失败')
  const rpcCode = code === 'NOT_FOUND' ? RESOURCE_ERROR.notFound : RESOURCE_ERROR.server
  return {
    jsonrpc: '2.0',
    id,
    error: {
      code: rpcCode,
      message: rpcCode === RESOURCE_ERROR.notFound ? `资源不存在：${message}` : message,
      ...(code ? { data: { ok: false, code, error: message } } : {}),
    },
  }
}

export { failure as resourceFailure }
