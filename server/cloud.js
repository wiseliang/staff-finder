import sdk from 'tencentcloud-sdk-nodejs-iai';

export const isNoFace = code => code === 'NO_FACE' || /NoFace/.test(code || '');

export function describeCloudError(code = '') {
  if (/AuthFailure/.test(code)) return '腾讯云凭证验证失败，请管理员检查服务配置。';
  if (/UnauthorizedOperation/.test(code)) return '腾讯云接口权限不足，请管理员检查账号授权。';
  if (/InArrears|ResourceUnavailable/.test(code)) return '腾讯云服务暂不可用，请管理员检查服务开通状态与余额。';
  if (/GroupIdNotExist|GroupNotExist/.test(code)) return '云端人员库不存在，请管理员检查服务配置。';
  if (isNoFace(code)) return '没有检测到清晰人脸，请换一张正面、光线均匀的单人照片。';
  if (/Quality/.test(code)) return '照片未通过质量检查，请改善光线、避免遮挡后重试。';
  if (/ImageDecode|ImageFormat|ImageSize/.test(code)) return '云端无法读取照片，请换一张 JPG 或 PNG 照片。';
  if (/LimitExceeded|RequestLimitExceeded/.test(code)) return '云端处理繁忙或调用受限，请稍后重试。';
  if (/Timeout|NetworkError/.test(code)) return '云端响应超时，请稍后重试；录入操作请先检查人员列表。';
  return '云端处理未完成，请稍后重试或由管理员检查连接。';
}

export function cloudProvider(env) {
  const ready = !!(env.TENCENT_SECRET_ID && env.TENCENT_SECRET_KEY && env.TENCENT_GROUP_ID);
  const client = ready ? new sdk.iai.v20200303.Client({
    credential: { secretId: env.TENCENT_SECRET_ID, secretKey: env.TENCENT_SECRET_KEY },
    region: env.TENCENT_REGION || 'ap-guangzhou',
    profile: { httpProfile: { endpoint: 'iai.tencentcloudapi.com', reqTimeout: 20 } },
  }) : null;
  async function call(method, params) {
    if (!client) throw Object.assign(new Error('识别服务尚未配置，请联系管理员。'), { status: 503 });
    try { return method==='DescribePidOrders'?await client.request(method,params):await client[method](params); }
    catch (e) {
      throw Object.assign(new Error(describeCloudError(e.code)), {
        status: /NoFace|Quality|ImageDecode|ImageFormat|ImageSize/.test(e.code || '') ? 422 : 502,
        code: e.code,
      });
    }
  }
  return { ready, call, group: env.TENCENT_GROUP_ID };
}
