# G1 Workbench

G1 Workbench 是运行在 Windows 上的机器人工作台。你可以在独立窗口中查看宇树 G1 的三维模型，编辑 29 个关节的虚拟姿态，观察关节趋势，并查看地图和路线。模型及姿态编辑可离线使用。

## 直接运行

从[桌面版本下载页](https://github.com/LVSIN-LR/g1-workbench/releases)下载 Windows x64 ZIP，完整解压，然后双击 `G1 工作台.exe`。更新记录和源代码见[项目仓库](https://github.com/LVSIN-LR/g1-workbench)。

## 从源码启动

在 Windows 上安装 Node.js 22.12 或更新版本，打开项目目录，在 PowerShell 中运行以下命令。

```powershell
npm ci
npm run build
npm run desktop
```

首次安装依赖需要联网。官方 G1 模型随仓库提供，位于 `model/`。构建会读取 URDF 和网格，生成工作台所需的模型清单。开发时可用 `npm run dev` 打开前端开发服务。执行 `npm run package:win` 可生成 Windows 桌面发行包。

## 主要功能

- **机器人与虚拟姿态**　拖动视图、选择关节、查看角度和趋势，编辑姿态并通过 JSON 导入或导出。已保存在旧版浏览器界面的姿态可先从原界面导出，再导入桌面应用。
- **地图与路线**　可导入已有的 PCD 点云与路线 CSV。路线需要 `x_m`、`y_m` 或 `地图X_米`、`地图Y_米` 两列，单位为米。通过“工作台 → 选择建图记录目录”可以跟踪采集程序写入的点云。外部导航服务在本机 `127.0.0.1:18768` 运行时，工作台可读取它提供的地图和定位状态。地图采集、机器人定位和运动执行由外部系统负责。
- **传感器与 PC2 桌面**　配置 PC2 后，可手动打开只读预览。可用通道取决于现场传感器、数据话题和桌面会话。首次配置请复制 `pc2.example.json`，填写自己的主机、SSH 密钥位置和已核对的话题，再从“工作台 → 导入 PC2 配置”选择该文件。

首次试用可打开“建图与导航 → 实时建图”，点击“打开 PCD”，选择 `examples/demo-cloud.pcd` 查看人工构造的直角通道。再切换到“可视化导航”，点击“打开路线 CSV”，选择 `examples/demo-route.csv` 查看同一坐标系中的转弯路线。两份示例都使用米作为单位。

## 测试

完成构建后，使用 `npm test` 运行 TypeScript 和 Node.js 测试。安装 Python 3 后，可另行运行 `python -m unittest discover -s tests -p "test_*.py"` 检查采集端数据处理。

## 许可

工作台代码采用 [MIT 许可证](./LICENSE)。宇树官方 G1 模型来自 `unitreerobotics/unitree_ros` 的固定提交 `5994d4faef0a9cadd3287f8de0199a67eeb2a259`，模型文件采用上游 [BSD 3-Clause 许可证](./third-party/UNITREE-LICENSE.txt)。[官方 G1 模型目录](https://github.com/unitreerobotics/unitree_ros/tree/5994d4faef0a9cadd3287f8de0199a67eeb2a259/robots/g1_description)
