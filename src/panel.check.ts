import { defineCheck } from 'orca/testing'

export default defineCheck({
  fresh: {},
  withHistory: {
    storage: {
      history: [
        {
          id: 'check-1',
          command: 'android info',
          args: ['info'],
          exitCode: 0,
          stdout: 'Android SDK: C:\\Users\\dev\\AppData\\Local\\Android\\Sdk',
          stderr: '',
          durationMs: 42,
          notFound: false,
          ranAt: 1700000000000
        }
      ]
    }
  }
})
