import { EditorView, ViewPlugin } from "@codemirror/view";
import { forceRefreshEffect } from "./refresh-effect";

// CodeMirror 的 composing 只在首个 DOM 变更后才为真。旧 WebKit 在此之前也可能
// 发送普通 Enter/方向键，必须在按键映射之前拦截传播，而不能取消输入法默认行为。
const composingViews = new WeakSet<EditorView>();

export const imeState = {
  isViewComposing(view: EditorView): boolean {
    return composingViews.has(view);
  },
};

export const imeGuardPlugin = ViewPlugin.fromClass(
  class {
    private unlockTimer: ReturnType<typeof setTimeout> | undefined;

    constructor(readonly view: EditorView) {
      const dom = view.contentDOM;
      dom.addEventListener("compositionstart", this.start, true);
      dom.addEventListener("compositionupdate", this.start, true);
      dom.addEventListener("compositionend", this.finish, true);
      dom.addEventListener("keydown", this.onKeyDown, true);
      dom.addEventListener("beforeinput", this.onBeforeInput, true);
      dom.addEventListener("blur", this.finish, true);
    }

    private readonly start = () => {
      clearTimeout(this.unlockTimer);
      this.unlockTimer = undefined;
      composingViews.add(this.view);
    };

    private readonly finish = () => {
      if (!composingViews.has(this.view) || this.unlockTimer !== undefined) return;
      // 部分 WebKit 先发 compositionend，再提交 DOM 或发送确认 Enter。
      this.unlockTimer = setTimeout(() => {
        this.unlockTimer = undefined;
        composingViews.delete(this.view);
        this.view.dispatch({ effects: forceRefreshEffect.of(true) });
        this.view.requestMeasure();
      }, 32);
    };

    private readonly onKeyDown = (e: KeyboardEvent) => {
      const active = composingViews.has(this.view);
      if (
        e.isComposing || e.keyCode === 229 ||
        (active && (this.unlockTimer === undefined || e.key === "Enter"))
      ) {
        e.stopImmediatePropagation();
        if (e.key === "Escape") this.finish();
      }
    };

    private readonly onBeforeInput = (e: InputEvent) => {
      // 某些输入法结束时缺少 compositionend，但会再发送普通 insertText。
      if (e.inputType === "insertText" && e.isComposing === false) this.finish();
    };

    destroy() {
      clearTimeout(this.unlockTimer);
      composingViews.delete(this.view);
      const dom = this.view.contentDOM;
      dom.removeEventListener("compositionstart", this.start, true);
      dom.removeEventListener("compositionupdate", this.start, true);
      dom.removeEventListener("compositionend", this.finish, true);
      dom.removeEventListener("keydown", this.onKeyDown, true);
      dom.removeEventListener("beforeinput", this.onBeforeInput, true);
      dom.removeEventListener("blur", this.finish, true);
    }
  }
);
