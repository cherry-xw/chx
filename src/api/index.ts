import { Middleware, ServeCreator, mergeDuplicateRequests, processCache, core } from 'chery-fetch'
import tokenRefreshMiddleware from './middleware/token'
import { cloudOrigin } from '@/api/cloudOrigin'

const middleware = new Middleware<API.Context<any>>([processCache, mergeDuplicateRequests, core])

const prefixURL = `${cloudOrigin}/api`

const serve = ServeCreator<{
  data: any
  status: boolean
  msg: string
}>(prefixURL, 'POST', { middleware })

const tmiddleware = new Middleware([
  tokenRefreshMiddleware,
  processCache,
  mergeDuplicateRequests,
  core
])

export const tServe = ServeCreator(prefixURL, 'POST', {
  middleware: tmiddleware
})

export default serve
