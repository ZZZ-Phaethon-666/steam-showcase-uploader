# Steam 展柜上传器 · Steam Showcase Uploader

把切好的 GIF 竖条一键发布成 Steam 创意工坊物品，用来在个人资料的“我的创意工坊展柜”里拼出一整幅会动的画面。

A Chrome extension that publishes GIF slices as Steam Workshop items, so they can be arranged in the **My Workshop Showcase** on your profile as one big animated picture. English below.

> ⚠️ **非官方工具。** 它借用你已经登录的 Steam 网页聊天，用 Steam 客户端的内部协议发布物品。Valve 没有公开这个接口，随时可能封堵，使用风险自负。扩展不会读取、保存或发送你的密码和登录信息。

## 它做了什么

- 在你已登录的 [Steam 网页聊天](https://steamcommunity.com/chat) 里，通过页面已经打开的 Steam 连接发送三条消息：申请上传位置、确认上传、发布成 Spacewar（app 480）的创意工坊物品。
- 文件直接从你的浏览器传到 Steam 自己的云存储（Google / Amazon / Azure 上以 `steamcloud` 开头的地址），不经过任何第三方服务器。
- **防黑边：** Steam 的图片服务器会把展柜图片缩成 150×150 的方块，两边补黑边。勾选“防止缩小”后，扩展会把 GIF / PNG 文件的最后一个字节改成 `0x21`，图片服务器就读不懂这个文件，直接返回原图。浏览器会忽略这个字节，所以图片照常显示。原文件不会被修改。

## 安装

1. 到 [Releases](https://github.com/ZZZ-Phaethon-666/steam-showcase-uploader/releases/latest) 下载 `steam-showcase-uploader-v1.0.0.zip`，解压到一个固定的位置（以后别删，Chrome 每次启动都从那里加载）。
2. Chrome 打开 `chrome://extensions`，打开右上角的 **开发者模式**。
3. 点 **加载已解压的扩展程序**，选择解压出来、里面直接有 `manifest.json` 的那个文件夹。（如果下载的是整个仓库，就选其中的 `extension` 文件夹。）
4. 工具栏会多一个蓝色图标（五根竖条加一个向上的箭头）。

Edge 也可以：打开 `edge://extensions`，步骤相同。

## 使用

1. 在 Chrome 里打开 <https://steamcommunity.com/chat>，确认已经登录、好友列表已经加载出来。
2. 点扩展图标，打开上传面板。顶部显示绿色的“已连接 Steam”就可以了。
3. 选择或拖入 GIF。文件按名字排序，建议命名为 `r1_1.gif … r3_5.gif`（第几行、第几格）。
4. 设置标题模板，比如 `薇薇安 · {name}`；勾选“防止缩小”（推荐）；可见性选 **公开**，展柜只能放公开物品；勾选版权确认。
5. 点 **开始上传**。每个文件之间会停 1.5 秒，避免请求太快。
6. 上传完成后，去 **编辑个人资料 → 展柜管理器**，添加“我的创意工坊展柜”，按顺序把物品放进格子。新物品的图片可能要一两分钟后才显示。

第一次用建议先选 **仅自己可见** 传一张，确认流程没问题。

## 切片规格

| 项目 | 数值 |
|---|---|
| 每格尺寸 | **126 × 354** 像素（显示时约 122 × 344） |
| 每行 | 5 格，格间约 4 像素 |
| 格数 | 默认 5 格；在 [点数商店](https://store.steampowered.com/points/shop/c/profileshowcases) 每升 1 级 +5 格，最多 15 格（3 行） |
| 文件大小 | 每格建议 3 MB 以内 |

用 ffmpeg 把一行宽 646 像素、高 354 像素的视频（5 × 126 加上 4 个 4 像素的间隔）切成 5 个 GIF。间隔里的 4 像素会被丢掉，这样拼起来时画面刚好对得上：

```bash
for i in 0 1 2 3 4; do
  ffmpeg -i row.mp4 -vf "crop=126:354:$((i*130)):0,fps=20,split[a][b];[a]palettegen[p];[b][p]paletteuse" r1_$((i+1)).gif
done
```

## 常见问题

- **“没有找到 Steam 网页聊天”**：先打开 <https://steamcommunity.com/chat> 并登录，面板会自动重新检测。
- **“需要先接受创意工坊法律协议”**：点面板里的链接接受协议后再试。
- **我的“创意工坊物品”列表里看不到这些切片**：这是正常的。用这种方式发布的物品不会出现在列表里，但可以放进展柜。主页侧栏的数量里会算上它们。
- **展柜里还是小方块**：确认上传时勾选了“防止缩小”。已经上传的物品需要重新上传。

## 开发

```bash
npm test   # 离线测试：用一个假的 Steam 连接检查消息编码和安全检查
```

| 文件 | 作用 |
|---|---|
| `extension/steam.js` | 注入 Steam 网页聊天页面运行，只会做四件事：检查连接、申请上传、确认上传、发布。必须完全自包含。 |
| `extension/storage.js` | 检查上传地址和请求头只能是 Steam 的云存储；“防止缩小”的字节修改。 |
| `extension/panel.*` | 上传面板。 |
| `test/run.mjs` | 离线测试。 |

## 致谢

思路来自开源项目 [Artwork Profiles Uploader](https://github.com/snawsdesigns/Artwork-Profiles-Uploader)（MIT 许可），本项目的代码是重新编写的。协议字段参考 [SteamDatabase/Protobufs](https://github.com/SteamDatabase/Protobufs)。

---

## English

**Unofficial.** It uses your logged-in Steam Chat page to publish items through the Steam client's internal protocol. Valve can block this at any time; use at your own risk. The extension never reads, stores or sends your password or login.

**Install:** download `steam-showcase-uploader-v1.0.0.zip` from [Releases](https://github.com/ZZZ-Phaethon-666/steam-showcase-uploader/releases/latest) and unzip it somewhere permanent, open `chrome://extensions`, turn on Developer mode, choose **Load unpacked** and pick the unzipped folder (the one that directly contains `manifest.json`).

**Use:** open <https://steamcommunity.com/chat> and sign in, click the extension icon, add your GIF slices (sorted by file name), keep "Stop Steam from shrinking it" checked, choose **Public**, confirm you have the right to publish them, and press **Start upload**. Then add a **My Workshop Showcase** in Edit Profile → Showcases and put the items into the slots in order.

**Slice size:** 126 × 354 px, 5 per row; 5 slots by default, up to 15 after two Points Shop upgrades.

**Why the last byte?** Steam's image server shrinks showcase images into a 150×150 box with black bars. When the last byte of a GIF or PNG is changed to `0x21`, that server can no longer read the file and serves the original, which browsers still display normally. Your own file is not modified.

Credit: inspired by [Artwork Profiles Uploader](https://github.com/snawsdesigns/Artwork-Profiles-Uploader) (MIT); this code was written from scratch. MIT licensed.
