# 飞书应用和登录

分身读写飞书靠 lark-cli，lark-cli 要先挂在一个飞书自建应用上，再由用户本人扫码授权。全程用户只需要在浏览器里点几下、用飞书扫码。

lark-cli 自带详细说明，拿不准的时候读：`lark-cli skills read lark-shared` 和它的 `references/lark-shared-config-init.md`、`references/lark-shared-identity-and-permissions.md`。

## 1. 建应用

`lark-cli auth status` 报没配置时：

1. 后台跑 `lark-cli config init --new`，它会一直等用户在浏览器里完成。从输出里拿到链接。
2. 用 `lark-cli auth qrcode` 把链接转成二维码图片，链接和二维码一起给用户。链接原样转发，一个字符都不要改。
3. 告诉用户：打开链接，按页面提示建一个应用（名字随便起，比如「我的分身」），建完回来说一声。
4. 等后台命令结束，再跑 `lark-cli auth status` 确认有了 `appId`。

用户的飞书如果是公司账号，建应用可能要管理员审批。告诉他这一步卡住就找公司飞书管理员，或者先用个人飞书（自己注册一个团队）跟着做。

## 2. 以本人身份登录

分身只需要消息相关的权限：

```bash
lark-cli auth login --domain im --no-wait --json
```

把返回的链接同样转成二维码给用户，他扫码同意以后，用返回的 device code 跑 `lark-cli auth login --device-code <code>` 完成登录。

完成后 `lark-cli auth status` 里 `identities.user.status` 应该是 ready，`scope` 里至少有这几项：读群列表 `im:chat:read`，读群消息和私聊 `im:message.group_msg:get_as_user`、`im:message.p2p_msg:get_as_user`，以本人身份发消息 `im:message.send_as_user`，以本人身份建群 `im:chat:create_by_user`。缺了就按缺的 scope 再登录一次（`--scope "<缺的那项>"`），授权会累加。

## 3. 机器人权限

自检时机器人要在测试群里发消息。机器人的权限不靠登录，要在飞书开发者后台给应用开通。`lark-cli im +messages-send --as bot` 报权限不够时，报错里有 `console_url`，原样给用户，告诉他在打开的页面里开通「以应用身份发消息」相关权限，开通后可能要发布一个应用版本才生效。

## 4. 授权过期

用户授权大约七天过期，过期后分身会在终端里报「飞书授权失效了」。重新跑第 2 步登录就好，不用重建应用。
