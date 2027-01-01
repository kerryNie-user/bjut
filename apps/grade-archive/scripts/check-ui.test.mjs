import assert from "node:assert/strict";
import test from "node:test";
import { inspectUiSource } from "./check-ui.mjs";

test("页面只能通过组件库入口使用交互控件、面板和通知", () => {
  for (const code of [
    "<button>查询</button>",
    "document.createElement('input')",
    "React.createElement('select')",
    "import { Button } from '../components/ui/Button'",
    "import { Link as LocalLink } from 'react-router-dom'",
    "import('../components/ui/ToastProvider')",
    "require('../components/ui/Select')",
    "<div className={'panel'} />",
    "<div className={ok ? 'toast' : 'error-state'} />",
    "<div className={`panel-heading ${style}`} />",
  ]) {
    assert.ok(inspectUiSource("pages/Example.tsx", code).length > 0, code);
  }
});

test("允许组件库内部实现、测试和使用公开入口的页面", () => {
  assert.deepEqual(inspectUiSource("components/ui/Controls.tsx", "<input/>"), []);
  assert.deepEqual(inspectUiSource("pages/Example.test.tsx", "<dialog/>"), []);
  assert.deepEqual(
    inspectUiSource(
      "pages/Example.tsx",
      "import { Button } from '../components/ui'; const page = <Button>更新</Button>",
    ),
    [],
  );
});

test("独立文字按钮保留标准外观，列表行和分段选择可自定义布局", () => {
  const inspect = (code) => inspectUiSource("pages/Example.tsx", code);
  for (const code of [
    "<Action onClick={retry}>重试</Action>",
    "<Action aria-expanded={open}>抄送 / 密送 <ChevronDown /></Action>",
  ]) {
    assert.match(inspect(code)[0], /Button/);
  }
  for (const code of [
    "<Button aria-expanded={open}>抄送 / 密送 <ChevronDown /></Button>",
    '<Action className="message-row">主题</Action>',
    "<SegmentedControl><Action>全部</Action></SegmentedControl>",
  ]) {
    assert.deepEqual(inspect(code), []);
  }
});
