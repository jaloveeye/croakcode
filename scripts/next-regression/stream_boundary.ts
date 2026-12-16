test("스트림 바이트 기본 경계와 0, 다중 청크를 구별한다", async () => {
  const previous = process.env.CROAKCODE_MAX_STREAM_BYTES
  const run = async (size: number) => {
    const gate = {
      publicKey: generateKeyPairSync("ed25519").publicKey,
      async post() {
        const end = await sseResponse([{content:"ok",finish:"stop"}]).bytes()
        const padding = new Uint8Array(size - end.length)
        padding.fill(32); padding[0] = 58; padding[padding.length - 1] = 10
        return new Response(new ReadableStream({
          start(c) {
            c.enqueue(padding)
            c.enqueue(end)
            c.close()
          },
        }), {headers:{"content-type":"text/event-stream"}})
      },
    }
    return chatTurn(gate, {sid:"s",rid:"r"}, [{role:"user",content:"hi"}], [], async () => "", 1)
  }
  try {
    delete process.env.CROAKCODE_MAX_STREAM_BYTES
    const max = 8 * 1024 * 1024
    expect((await run(max)).text).toBe("ok")
    await expect(run(max+1)).rejects.toThrow()
    process.env.CROAKCODE_MAX_STREAM_BYTES = "0"
    expect((await run(max+1)).text).toBe("ok")
    process.env.CROAKCODE_MAX_STREAM_BYTES = "300"
    await expect(run(301)).rejects.toThrow()
  } finally {
    if (previous === undefined) delete process.env.CROAKCODE_MAX_STREAM_BYTES
    else process.env.CROAKCODE_MAX_STREAM_BYTES = previous
  }
})
