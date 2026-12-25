import { describe, it, expect } from 'vitest'
import { plainDavOrigin } from '../lib/plainDav'

describe('plainDavOrigin', () => {
  it('names the server of an unencrypted address outside this computer', () => {
    expect(plainDavOrigin(' http://nas.example.test:5232/erika/ ')).toBe('http://nas.example.test:5232')
    expect(plainDavOrigin('http://192.0.2.7/')).toBe('http://192.0.2.7')
    expect(plainDavOrigin('http://127.0.0.1.example.test/')).toBe('http://127.0.0.1.example.test')
  })
  it('is empty for https, this computer and text that is no address', () => {
    for (const v of ['https://nas.example.test/', 'http://localhost:5232/', 'http://dav.localhost/', 'http://127.0.0.2/', 'http://[::1]:5232/', '', 'nas']) expect(plainDavOrigin(v)).toBe('')
  })
})
