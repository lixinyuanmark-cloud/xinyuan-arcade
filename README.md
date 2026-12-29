# Xinyuan's Arcade（`xinyuan.li`）上线指南

这套项目包含：
- **游戏大厅首页**（`index.html`、`games.json`、`site.json`）与演示游戏（`games/star-catcher/index.html`）
- **Cloudflare Pages 自动发布接口**（`functions/api/publish.js`、`functions/api/games.js`）
- **备用网页上传页**（`/studio.html`）与 **隐私说明页**（`/privacy.html`）
- **ChatGPT 自定义 GPT 配置**（`chatgpt/custom-gpt-instructions.txt`、`chatgpt/openapi.yaml`）

发布单个游戏时，网页上传、`publishGame` 和 MCP `publish_game` 都按 HTML 的 UTF-8 字节数计算大小。超过 10 MiB 会提示加载可能较慢，最多可发布 25 MiB（26,214,400 字节）。超过上限会在写入 GitHub 前拒绝。

---

## 第 1 步：用儿子的 GitHub 建仓库并上传代码

1. 用**儿子的 GitHub 账号**登录 [github.com](https://github.com)，点右上角 **+** → **New repository**：
   - Repository name 填：`xinyuan-arcade`
   - 选 **Public** 或 **Private** 都可以（Cloudflare Pages 都支持）
   - 先**不要**勾选 Add a README file，直接点 **Create repository**。
2. 把本项目里的所有文件和文件夹（`index.html`、`games.json`、`site.json`、`privacy.html`、`studio.html`、`games/`、`functions/`、`chatgpt/`）推到这个仓库的 `main` 分支：
   - **方法 A（网页直接上传，零命令行）**：在刚建好的空仓库页面点 `uploading an existing file`，把解压后的文件全部拖进去（注意保留 `games/star-catcher/index.html` 和 `functions/api/*.js` 目录结构），点 **Commit changes**。
   - **方法 B（命令行推送，更稳，推荐）**：
     ```bash
     cd xinyuan-arcade
     git init -b main
     git add .
     git commit -m "Initial Xinyuan's Arcade"
     git remote add origin https://github.com/<儿子的GitHub用户名>/xinyuan-arcade.git
     git push -u origin main
     ```
3. **生成一个只限这一个仓库的细粒度 Token（供发布接口自动提交游戏）**：
   - 打开 GitHub 右上角头像 → **Settings** → 左侧最底部 **Developer settings** → **Personal access tokens** → **Fine-grained tokens** → **Generate new token**。
   - Token name 填：`xinyuan-arcade-publisher`
   - Expiration 选：`1 year`（或 Custom）
   - Repository access 选：**Only select repositories** → 只勾选 **`xinyuan-arcade`**
   - Permissions → **Repository permissions** → 把 **Contents** 改为 **Read and write**（其他全部保持 No access）
   - 点 **Generate token**，复制保存好（后面填进 Cloudflare 环境变量 `GITHUB_TOKEN`）。

---

## 第 2 步：在 Cloudflare 接入 `xinyuan.li` 并部署 Pages

### 2.1 把域名接入 Cloudflare（无需动旧 DDNS）
1. 登录 [dash.cloudflare.com](https://dash.cloudflare.com) → 点 **Add a domain** → 输入 `xinyuan.li` → 选 **Free（免费版）**。
2. Cloudflare 会给出 **2 个 Nameserver（NS）地址**（形如 `xxx.ns.cloudflare.com`、`yyy.ns.cloudflare.com`）。
3. 到你购买 `xinyuan.li` 的**域名注册商**后台，把域名 DNS 服务器（NS）从原来的 `f1g1ns1.dnspod.net` / `f1g1ns2.dnspod.net` 替换成 Cloudflare 给的这 2 个地址保存。
   - **不用管家里路由器上的旧 DNSPod DDNS**：NS 切到 Cloudflare 后，全网不再读 DNSPod，旧 DDNS 不会干扰网站。
4. 等几分钟到半小时，Cloudflare 显示 `Active` 即可。

### 2.2 创建 Cloudflare Pages 项目
1. 在 Cloudflare 左侧进入 **Workers & Pages** → **Create** → 切到 **Pages** 标签 → **Import an existing Git repository**。
2. 授权并选择儿子的 GitHub 仓库 **`xinyuan-arcade`**，点 **Begin setup**：
   - Production branch：`main`
   - Framework preset：`None`
   - Build command：留空
   - Build output directory：留空（或填 `.`）
3. 先点 **Save and Deploy** 完成首次部署。
4. 进入该项目的 **Settings → Variables and Secrets**，在 **Production** 下新增 4 个变量：
   - `GITHUB_OWNER`：儿子的 GitHub 用户名（明文）
   - `GITHUB_REPO`：`xinyuan-arcade`（明文）
   - `GITHUB_TOKEN`：第 1 步生成的细粒度 GitHub Token（选 **Encrypt / Secret**）
   - `PUBLISH_TOKEN`：你自己随便生成一串 24 位以上随机字母数字当「发布密码」（选 **Encrypt / Secret**，保存好，第 3 步要填进 ChatGPT）
5. 进入该项目的 **Deployments**，点最新一次部署右侧的 `...` → **Retry deployment**（让刚加的环境变量生效）。
6. 进入该项目的 **Custom domains** → 点 **Set up a custom domain**：
   - 添加 `xinyuan.li`（Cloudflare 会自动添加 DNS 记录并签发 HTTPS 证书）
   - 再添加 `www.xinyuan.li`（可选）
7. 打开浏览器访问 `https://xinyuan.li`，能看到游戏大厅并点开玩 **Star Catcher** 即表示网站上线成功！

---

## 第 3 步：在 ChatGPT 创建专属「游戏发布助手」（Custom GPT）

> 需要一个付费 ChatGPT（Plus/Pro）账号来创建；创建后选「仅拥有链接的人可见」，分享链接给儿子后，就算儿子用的是免费账号也能直接用。

1. 打开 [chatgpt.com](https://chatgpt.com) → 左侧 **GPTs（探索 GPT）** → 右上角 **+ Create（创建）** → 切到 **Configure（配置）** 标签：
   - **Name**：`Xinyuan 游戏发布助手`
   - **Description**：`帮 Xinyuan 设计、修改并自动发布小游戏到 xinyuan.li`
   - **Instructions**：把本项目 `chatgpt/custom-gpt-instructions.txt` 的全文完整粘贴进去。
   - **Conversation starters**（可选，方便小朋友点）：
     - `帮我做一个贪吃蛇游戏，做好直接发布到网站！`
     - `看看我的网站上现在有哪些游戏？`
     - `帮我把 star-catcher 升级一下，加一个无敌护盾！`
2. 往下滚到 **Actions** → 点 **Create new action**：
   - **Authentication**：选 **API Key** → Auth Type 选 **Bearer** → 填入你在第 2 步设定的 **`PUBLISH_TOKEN`** → 点 Save。
   - **Schema**：把本项目 `chatgpt/openapi.yaml` 的全文粘贴进去（确认下面识别出 `getGames` 和 `publishGame` 两个操作）。
   - **Privacy policy**：填 `https://xinyuan.li/privacy.html`。
3. 点右上角 **Create / Save**，可见范围选 **Anyone with the link（仅拥有链接的人）**，把生成的专属 GPT 链接发给儿子收藏即可！

---

## 第 4 步：上线测试 & 以后加 YouTube 频道

- **端到端测试**：打开刚建好的「Xinyuan 游戏发布助手」，发一句：「帮我做一个简单的点击打气球小游戏，做好后直接发布到我的网站」。ChatGPT 写完代码并调用 `publishGame` 后，等 20–30 秒刷新 `https://xinyuan.li`，就能看到新游戏卡片并直接开玩！
- **备用手动发布**：如果哪天想直接拖一个 `.html` 文件上去，打开 `https://xinyuan.li/studio.html`，输入 `PUBLISH_TOKEN` 也能一键发布。
- **以后加 YouTube 频道**：编辑仓库里的 `site.json`，把 `"enabled"` 改为 `true` 并填上 `"channelName"` 和 `"channelUrl"`，首页就会自动显示 YouTube 频道按钮和入口；也可以在 Cloudflare 的 **Rules → Redirect Rules** 加一条 `yt.xinyuan.li` 跳转到频道网址。
