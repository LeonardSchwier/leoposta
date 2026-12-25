import { loadToken, allowedOrigins, signInLink } from './lib/token.js'

console.log(signInLink(loadToken(), process.argv[2] || allowedOrigins()[0]))
