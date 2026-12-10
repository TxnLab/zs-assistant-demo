import * as assistant from '.'

describe('the assistant’s public surface', () => {
  it('exports what the page wires up', () => {
    expect(Object.keys(assistant).sort()).toEqual([
      'contextPack',
      'createApprovals',
      'createChat',
      'spendingTools',
      'systemMessage',
      'untrusted',
    ])
  })
})
