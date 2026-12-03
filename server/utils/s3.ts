import { S3Client, PutObjectCommand, GetObjectCommand, HeadBucketCommand, CreateBucketCommand } from '@aws-sdk/client-s3'
import { getSignedUrl } from '@aws-sdk/s3-request-presigner'

/**
 * RustFS 通过 S3 协议接入。业务代码只认 S3_* 环境变量，
 * 与文档一致：预签名 URL 直传/下载，web 进程不代理产物流量。
 */
const cfg = useRuntimeConfig()

export const s3 = new S3Client({
  endpoint: cfg.s3Endpoint,
  region: 'us-east-1', // RustFS 单节点不校验 region，固定一个占位值
  forcePathStyle: true, // RustFS 无虚拟桶域名
  credentials: {
    accessKeyId: cfg.s3AccessKey,
    secretAccessKey: cfg.s3SecretKey,
  },
})

export const bucket = cfg.s3Bucket

/** 启动时确保 bucket 存在（已存在则忽略） */
export async function ensureBucket(): Promise<void> {
  try {
    await s3.send(new HeadBucketCommand({ Bucket: bucket }))
  } catch {
    await s3.send(new CreateBucketCommand({ Bucket: bucket }))
  }
}

/** 生成上传用预签名 URL（PUT），Runner 直传截图/录屏 */
export function presignPut(key: string, contentType: string, expiresIn = 900): Promise<string> {
  return getSignedUrl(s3, new PutObjectCommand({ Bucket: bucket, Key: key, ContentType: contentType }), { expiresIn })
}

/** 生成下载用预签名 URL（GET），artifacts API 返回 302 用 */
export function presignGet(key: string, expiresIn = 3600): Promise<string> {
  return getSignedUrl(s3, new GetObjectCommand({ Bucket: bucket, Key: key }), { expiresIn })
}

/** 服务端直接上传 Buffer（截图/录屏落盘用） */
export async function putObject(key: string, body: Buffer, contentType: string): Promise<void> {
  await s3.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: body, ContentType: contentType }))
}

/**
 * 读取对象并交给 artifacts API 以流代理给浏览器。
 * 注意：RustFS 在容器内网（http://rustfs:9000），浏览器跨机访问不了该主机名，
 * 所以下载必须经 web 代理，不能用预签名 URL 直接跳转（那种 URL 指向内网地址）。
 */
export async function getObjectBody(key: string) {
  const res = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }))
  return res.Body
}

/** 产物 key 规则：<runId>/<deviceIdx>/<文件名> */
export function artifactKey(runId: string, deviceIdx: number, file: string): string {
  return `runs/${runId}/${deviceIdx}/${file}`
}
