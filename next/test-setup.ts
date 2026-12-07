import { tmpdir } from "node:os"
import { join } from "node:path"

// 테스트가 개발자 PC의 설치본 `~/.croakcode` 설정에 의존하지 않게 격리한다.
// config.test.ts 는 각 테스트에서 이 값을 자신의 임시 디렉터리로 덮어쓴다.
if (!process.env.CROAKCODE_LEGACY_CONFIG_DIR) {
  process.env.CROAKCODE_LEGACY_CONFIG_DIR = join(tmpdir(), "croakcode-test-no-legacy-config")
}
