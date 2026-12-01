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

- **机器人总览**　工作台会订阅已配置的 LowState。开机后收到首帧，模型才显示真机姿态。29 个关节跟随实测角度。核实并启用骨盆惯导后，机身也随实测朝向转动。模型以骨盆为基准，查看机器人在地图中的位置请打开可视化导航。断流时会标出末次姿态和收帧时间。
- **虚拟姿态**　可离线编辑关节，导入、导出姿态 JSON。已保存在旧版浏览器界面的姿态可先从原界面导出，再导入桌面应用。
- **地图与路线**　可导入已有的 PCD 点云与路线 CSV。路线需要 `x_m`、`y_m` 或 `地图X_米`、`地图Y_米` 两列，单位为米。通过“工作台 → 选择建图记录目录”可以跟踪采集程序写入的点云。外部导航服务在本机 `127.0.0.1:18768` 运行时，工作台可读取它提供的地图和定位状态。地图采集、机器人定位和运动执行由外部系统负责。
- **PC2 桌面**　可手动打开已有桌面会话的只读画面。

## 接入真机与传感器

复制 `pc2.example.json` 到自己的配置文件，填写 PC2 主机、SSH 密钥位置和 ROS 环境，将顶层 `enabled` 设为 `true`。核对每个通道的数据源后，再将对应的 `verified` 设为 `true`。骨盆惯导坐标系还需通过 `telemetry.imuFrameVerified` 单独启用。在“工作台 → 导入 PC2 配置”中载入该文件。连接信息和相机序列号保存在本机。

| 传感器 | 在工作台中查看 |
|---|---|
| RGB 相机 | 打开“传感器”即可预览已配置的视频流。使用宇树视频组播时，按 PC2 的实际网卡设置 `rgb.interface`。 |
| Mid360 点云 | 显示收到的点云及收帧状态。话题存在但没有新点云时，界面显示等待或过期。 |
| 惯导 | 骨盆、躯干和雷达分别显示各自可用的测量量及收帧时间。 |
| 深度相机 | 可读取已有深度流。在启用 `standbyCapture` 的配置中，确认机器人处于 Hiking 待机后点击深度预览按钮。优先读取共享深度，必要时才临时读取指定序列号的 D435i。点击停止、离开页面或到达 `standbyMaxSeconds` 设定的时限都会结束临时采集。 |
| 环境传感器 | 点击“查找环境传感器”，可读取 PC2 通过标准 ROS 消息发布的温度、相对湿度、气压和照度。 |

首次试用可打开“建图与导航 → 实时建图”，点击“打开 PCD”，选择 `examples/demo-cloud.pcd` 查看人工构造的直角通道。再切换到“可视化导航”，点击“打开路线 CSV”，选择 `examples/demo-route.csv` 查看同一坐标系中的转弯路线。两份示例都使用米作为单位。

## 测试

完成构建后，使用 `npm test` 运行 TypeScript 和 Node.js 测试。采集端测试使用 Python 3、NumPy 和 OpenCV。在独立 Python 环境中运行以下命令。相机进程释放测试使用 Linux 进程接口，在 Windows 上会自动跳过。

```powershell
python -m pip install numpy opencv-python
python -m unittest discover -s tests -p "test_*.py"
```

## 许可

工作台代码采用 [MIT 许可证](./LICENSE)。宇树官方 G1 模型来自 `unitreerobotics/unitree_ros` 的固定提交 `5994d4faef0a9cadd3287f8de0199a67eeb2a259`，模型文件采用上游 [BSD 3-Clause 许可证](./third-party/UNITREE-LICENSE.txt)。[官方 G1 模型目录](https://github.com/unitreerobotics/unitree_ros/tree/5994d4faef0a9cadd3287f8de0199a67eeb2a259/robots/g1_description)
