# On set · 布景与声音练习

These five models are built from [OpenTV’s Sculta presets](../../server/media/sculta.ts). The previews come from Sculta 0.4.7 with an isometric camera. Click an image to open the GLB, or use its preset ID to rebuild the scene.

下面五个模型均来自 [OpenTV 的 Sculta 预设](../../server/media/sculta.ts)，预览图由 Sculta 0.4.7 等距机位渲染。点击图片可下载 GLB，也可以按预设 ID 在项目里重新生成。

| GLB | Preset | Camera exercise / 机位练习 |
| --- | --- | --- |
| [![Room](interior-stage-room.png)](interior-stage-room.glb?raw=1) | `interior-stage-room` | Place two actors on opposite sides of the room. Cut to a reverse angle without swapping their screen positions.<br>两名演员分站房间两侧。切到反打机位，保持人物在画面中的左右关系。 |
| [![Lamp](cyber-street-lamp.png)](cyber-street-lamp.glb?raw=1) | `cyber-street-lamp` | Start on a pool of light. Tilt up until the sign enters the frame.<br>先拍地上的光斑，向上摇到招牌刚好入画。 |
| [![Pavilion](tang-pavilion-base.png)](tang-pavilion-base.glb?raw=1) | `tang-pavilion-base` | Put a column in the foreground. Move sideways until a figure appears.<br>让立柱挡住前景，横移机位，露出柱后的人。 |
| [![Airlock](scifi-airlock-door.png)](scifi-airlock-door.glb?raw=1) | `scifi-airlock-door` | Try a symmetrical front view. Then lower the camera until the frame towers over the actor.<br>先拍正面对称构图，再压低机位，比较门框和人物的比例。 |
| [![Pedestal](hero-prop-pedestal.png)](hero-prop-pedestal.glb?raw=1) | `hero-prop-pedestal` | Frame the top surface. Match its edge to the label in [Last Ferry](../last-ferry/tape.webp) for a graphic match cut.<br>给台面一个特写，让轮廓与[磁带标签](../last-ferry/tape.webp)的斜边对齐，再切镜头。 |

### Try a setup · 试摆机位

Use a fresh canvas and a [connected agent](../../README.md#technical-guide). Sculta runs as an external program. Its first run may fetch the package. The workflow writes local assets.

新建一张画布并[接入助手](../../README.zh-CN.md#technical-guide)。Sculta 是独立的建模工具，首次运行时可能需要下载安装包。下面的练习会把模型和预览保存到当前项目。

> Build the interior-stage-room preset with opentv_build_3d_sculta. Use the returned GLB path in opentv_stage_update on this canvas. Call opentv_render_3d_views twice, once for top and once for front. Stop after the local previews.

> 用 opentv_build_3d_sculta 生成 interior-stage-room 预设。把返回的 GLB 路径交给 opentv_stage_update，放到当前画布上。调用两次 opentv_render_3d_views，分别渲染 top 和 front。看到两张本地预览后就停下。

[Sculta guide / 建模指南](../../skills/opentv-3d-sculta/SKILL.md) · [Original cassette prop / 原创磁带道具](../last-ferry/cassette.sculta)

### Three entrances · 三场出场戏

Click a preview to download the GLB. Open the source to move furniture, change the spacing of the pillars or remove the rain. The rain streaks and ripples are static geometry.

点击预览图下载 GLB。打开源码可以移动家具、调整柱距，或去掉雨景。雨丝和涟漪都是静态几何体。

| Set / 布景 | Source / 源码 | A → B |
| --- | --- | --- |
| [![Sunset, chandelier and a corner sofa / 落日、吊灯与转角沙发](skyline-penthouse.png)](skyline-penthouse.glb?raw=1) | [Skyline Penthouse · 云端客厅](skyline-penthouse.sculta) | A guest holds the last letter. Slide left as you push in. Let the chandelier and coffee table leave the frame before the letter opens.<br>客人拿着最后一封信。往左前方推，等吊灯和茶几都出画再拆信。 |
| [![Pillars and four steps to the throne / 柱廊、四级台阶和宝座](sun-gate-hall.png)](sun-gate-hall.glb?raw=1) | [Sun Gate Hall · 朝阳殿](sun-gate-hall.sculta) | Start between the columns. Lower the camera along the aisle until the sun disc frames the regent’s head. Hold for the verdict.<br>从柱廊间起拍，沿中轴线边推边降。让日轮框住摄政王的头，停住等他宣判。 |
| [![Rooftop landing circle in slanting rain / 斜雨中的楼顶停机坪](storm-deck-helipad.png)](storm-deck-helipad.glb?raw=1) | [Storm Deck · 雨夜停机坪](storm-deck-helipad.sculta) | Start high enough to see the H. Drop below eye level as the runner turns to face the rooftop door. Keep the orange door on the left.<br>从能看清 H 标记的高处起拍。逃亡者转向楼顶的门时，把机位降到视线以下，让橙色的门留在画面左侧。 |

**Set the shot / 摆机位**

On a fresh canvas, pass the full source as `code` to `opentv_build_3d_sculta` with `unit: "m"` and `views: "iso"`. Use the returned `glbAsset.relativePath` as `glbRelativePath` in `opentv_stage_update`. Add one actor and two cameras. Keep the target and vertical field of view fixed as you move from A to B. Use 16:9 and studio lighting.

在新画布中，把源码全文作为 `code` 传给 `opentv_build_3d_sculta`，设置 `unit: "m"` 和 `views: "iso"`。把返回的 `glbAsset.relativePath` 作为 `glbRelativePath` 传给 `opentv_stage_update`。加一个人物和两个机位，选 16:9 画幅和棚拍光。从 A 移到 B，保持目标点和垂直视场角不变。

Stage 3D uses metres with Y up. Each foot position accounts for the height of the carpet, dais or landing pad. The Sculta source uses Z up.

3D 片场用米作单位，Y 轴向上。脚底坐标已计入地毯、高台或停机坪的高度。Sculta 源码则是 Z 轴向上。

| Stage 3D | Penthouse / 客厅 | Hall / 大殿 | Helipad / 停机坪 |
| --- | --- | --- | --- |
| Feet / 脚底 | `[0.97, 0.153, -0.25]` | `[-4, 0.88, 0.16]` | `[-0.11, 0.28, 2]` |
| Height / 身高 | 1.70 m | 1.72 m | 1.72 m |
| `rotationY` (rad) / 朝向（弧度） | -1.37 | 0.28 | -1.37 |
| Target / 目标点 | `[0.97, 1.31, -0.25]` | `[-4, 2.14, 0.16]` | `[-0.11, 1.43, 2]` |
| A | `[4.45, 1.62, 4.36]` | `[6.36, 2.45, 1.18]` | `[0.82, 4.2, 10.4]` |
| B | `[0.67, 1.48, 1.69]` | `[-0.72, 1.6, 0.26]` | `[0.12, 1.16, 4.2]` |
| FOV / 视场角 | 42° | 39° | 35° |

nateEc created these three sets with Sculta 0.4.7. The sources, models and previews use the [Apache 2.0 license](../../LICENSE). Rebuild from the repository root with the following command.

nateEc 用 Sculta 0.4.7 制作了这三处布景。源码、模型与预览图均采用 [Apache 2.0 许可](../../LICENSE)。在仓库根目录运行以下命令即可重新生成。

```sh
(
  for name in skyline-penthouse sun-gate-hall storm-deck-helipad; do
    base="examples/sets/$name"
    npx -y -p sculta-3d@0.4.7 sculta eval --scene --strict --unit m --view iso --size 768 \
      --out "$base.glb" --render "$base.png" "$base.sculta" || exit 1
  done
)
```

### Last train · 末班车

[![Subway platform with three columns, a clock and an orange bench / 地铁站台、三根立柱、时钟与橙色长椅](subway-platform.png)](subway-platform.glb?raw=1)

YichengQiao created the [subway platform scene](subway-platform.sculta) and used Sculta 0.4.7 to export the GLB model and render the PNG preview. All three files are licensed under [Apache 2.0](../../LICENSE).

YichengQiao 创作了[地铁站台场景](subway-platform.sculta)，并用 Sculta 0.4.7 导出 GLB 模型、渲染 PNG 预览图。场景源码、模型和预览图均采用 [Apache 2.0 许可](../../LICENSE)。

The platform has an open roof and open ends for camera placement. Pass the scene source as `code` to `opentv_build_3d_sculta` with `unit: "m"` and `views: "iso"`. Use the returned GLB path in `opentv_stage_update` on a fresh canvas.

站台顶部和两端留空，方便摆放机位。将源码全文作为 `code` 传给 `opentv_build_3d_sculta`，设置 `unit: "m"` 和 `views: "iso"`，再将返回的 GLB 路径交给 `opentv_stage_update`，放到新画布上。

**Reveal a waiting passenger / 让候车人从柱后出现**

In Stage 3D the track bed sits at ground level, so the platform is 1.4 m higher. Place a figure in front of the first orange seat. Set both cameras to a 38° field of view. Keep the target fixed and track two metres left to reveal the figure behind the middle column.

在 3D 片场中，轨道路基底面与地面齐平，站台比地面高 1.4 米。把人物放在第一张橙色座椅前方，将两个机位的视场角都设为 38°，固定目标点，向左横移两米，让人物从中间的立柱后露出。

| Stage 3D (Y up) / 片场坐标（Y 轴朝上） | [x, y, z] (m) |
| --- | --- |
| Passenger / 人物 | `[0, 1.4, -2.25]` |
| Target / 目标点 | `[0, 2.35, -2.25]` |
| A · Hidden / 遮挡 | `[0, 2.95, 2.25]` |
| B · Reveal / 显露 | `[-2, 2.95, 2.25]` |

Rebuild from the repository root / 在仓库根目录重新生成模型和预览

```sh
npx -y -p sculta-3d@0.4.7 sculta eval --scene --strict --unit m --view iso --size 768 \
  --out examples/sets/subway-platform.glb --render examples/sets/subway-platform.png \
  examples/sets/subway-platform.sculta
```

### Ward C · C 区病房

[![Hospital corridor with open window bays, a supply trolley and double doors / 医院走廊、开放式窗洞、治疗车和双开门](hospital-corridor.png)](hospital-corridor.glb?raw=1)

nateEc built this [hospital corridor](hospital-corridor.sculta) with Sculta 0.4.7. The source, GLB and preview are available under [Apache 2.0](../../LICENSE).

nateEc 用 Sculta 0.4.7 制作了这条[医院走廊](hospital-corridor.sculta)。源码、GLB 模型和预览图均采用 [Apache 2.0 许可](../../LICENSE)。

**Push past the trolley / 从治疗车旁推近**

Pass the source as `code` to `opentv_build_3d_sculta` with `unit: "m"` and `views: "iso"`. On a fresh canvas, use `glbAsset.relativePath` from the result as `glbRelativePath` in `opentv_stage_update`. Place one 1.7 m figure at the double doors. The floor slab raises the walking surface 10 cm above the Stage 3D grid.

将源码全文作为 `code` 传给 `opentv_build_3d_sculta`，设置 `unit: "m"` 和 `views: "iso"`。在新画布上调用 `opentv_stage_update`，将返回的 `glbAsset.relativePath` 填入 `glbRelativePath`。在双开门前放一个身高 1.7 米的人物。走廊地板比 3D 片场的网格高 10 厘米。

| Stage 3D (Y up) / 片场坐标（Y 轴朝上） | [x, y, z] (m) |
| --- | --- |
| Visitor / 访客 | `[-5.4, 0.10, 0.2]` |
| Shared target / 共同目标点 | `[-5.4, 1.38, 0.2]` |
| A · Entrance / 入口 | `[8.2, 1.38, 0.2]` |
| B · By the doors / 门前 | `[-3.1, 1.38, 0.2]` |

Set both cameras to 16:9 with a 38° field of view. Start just outside the open end at A. Move straight to B, keeping the visitor centred. Watch the trolley leave the left edge as the shot tightens from a full figure to the knees up.

两个机位都用 16:9 画幅和 38° 视场角。从走廊入口外的 A 机位沿直线推到 B 机位，让访客始终居中。注意治疗车从画面左侧出框的时机。起初能看见访客的全身，最后只拍到膝盖以上。

Rebuild from the repository root / 在仓库根目录重新生成模型和预览

```sh
npx -y -p sculta-3d@0.4.7 sculta eval --scene --strict --unit m --view iso --size 768 \
  --out examples/sets/hospital-corridor.glb --render examples/sets/hospital-corridor.png \
  examples/sets/hospital-corridor.sculta
```

<a id="sound"></a>

## Night Shift · 夜班

![Steam rising over the counter / 夜班厨房的蒸汽](../../docs/assets/readme/stills/night-shift.webp)

Record three sounds separately with your phone. Capture ten seconds of room tone, a rolling boil and one tap of the strainer. Carry the boil over the cut to the cook’s hands, then stop it on the tap. Play the sequence with the picture hidden. Can you still tell when the action changes?

用手机分开录三段声音。先录十秒厨房底噪，再录沸水声，最后录一下漏勺碰锅沿。切到手部特写时保留沸水声，等漏勺落下才收掉。闭眼听一遍，能不能听出动作发生变化的时刻？

Try the same edit with the ferry. [Oceanwavescrushing.ogg by Luftrum](https://commons.wikimedia.org/wiki/File:Oceanwavescrushing.ogg) is a two-minute coastal recording. If you use it, credit Luftrum, link the source and [CC BY 3.0](https://creativecommons.org/licenses/by/3.0/), and describe your edits.

换到渡轮场景也可以练同样的剪法。[Luftrum 录制的两分钟海浪声](https://commons.wikimedia.org/wiki/File:Oceanwavescrushing.ogg)可用于练习。使用时标注作者 Luftrum，附上原始链接与 [CC BY 3.0](https://creativecommons.org/licenses/by/3.0/)，并说明做了哪些剪辑。

<a id="trailer"></a>

## Signal · 信号

![A truck approaches a remote radio dish / 货车驶近山顶天线](../../docs/assets/readme/stills/signal.webp)

1. **Draw the reveal.** Follow [Blender Studio’s storyboard guide](https://studio.blender.org/tools/artist-guide/pre-production/storyboard). Sketch a wheel, a bend in the road and a wide shot of the dish. Hide the destination until the last panel.
2. **Build the road.** Use [Kenney’s Racing Kit](https://kenney.nl/assets/racing-kit) for a vehicle and track. Frame the scene in Blender and export a GLB or render a still for OpenTV. Study [Charge](https://studio.blender.org/projects/charge/) for the change of scale between a character and a large set.
3. **Check the light.** Try the [Ouchy Pier](https://polyhaven.com/a/ouchy_pier) and [Small Harbor 01](https://polyhaven.com/a/small_harbor_01) environments in Blender. Keep the lens fixed. Compare the highlight on the vehicle. Try [Rusty Metal 02](https://polyhaven.com/a/rusty_metal_02) on the antenna base.

1. **画出悬念。** 参考 [Blender Studio 分镜指南](https://studio.blender.org/tools/artist-guide/pre-production/storyboard)，依次画出轮胎、弯道和天线远景。只在最后一格揭开目的地。
2. **搭出道路。** 用 [Kenney 赛车套件](https://kenney.nl/assets/racing-kit)布置车辆和赛道。在 Blender 里取景，导出 GLB 或静帧供 OpenTV 使用。看一遍短片 [Charge](https://studio.blender.org/projects/charge/)，留意人物与大型场景之间的景别变化。
3. **对照光线。** 在 Blender 里固定镜头，切换 [Ouchy Pier](https://polyhaven.com/a/ouchy_pier) 和 [Small Harbor 01](https://polyhaven.com/a/small_harbor_01) 两种环境光，对比车身高光。天线基座可以试用 [Rusty Metal 02](https://polyhaven.com/a/rusty_metal_02) 材质。

The two concept images are [generated studies](../../docs/assets/readme/stills/). External assets are linked separately. Kenney marks the Racing Kit as CC0, and [Poly Haven’s asset license](https://polyhaven.com/license) covers its downloadable assets. Check the source pages for terms before redistributing other material.

两张概念图都是[生图练习](../../docs/assets/readme/stills/)，外部素材请从原页面获取。Kenney 赛车套件标注为 CC0，Poly Haven 下载素材适用[其素材许可](https://polyhaven.com/license)。转发其他内容前，请查看各自来源页的条款。
