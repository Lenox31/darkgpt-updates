# Animation de lancement DarkGPT : flotte directement sur le bureau (fond transparent, sans fenetre).
# Se ferme en fondu quand la fenetre de l'app est affichee.
param(
  [string]$Logo = (Join-Path $PSScriptRoot 'logo.png'),
  [string]$Snapshot = '',      # test : enregistre une image de l'animation puis quitte
  [int]$SnapshotMs = 1200
)
Add-Type -AssemblyName PresentationFramework, PresentationCore, WindowsBase, System.Xaml

[xml]$xaml = @'
<Window xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation"
        xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml"
        WindowStyle="None" AllowsTransparency="True" Background="Transparent"
        Topmost="True" ShowInTaskbar="False" ResizeMode="NoResize"
        WindowStartupLocation="CenterScreen" Width="460" Height="470" Opacity="0">
  <Window.Triggers>
    <EventTrigger RoutedEvent="Window.Loaded">
      <BeginStoryboard>
        <Storyboard>
          <DoubleAnimation Storyboard.TargetProperty="Opacity" From="0" To="1" Duration="0:0:0.45"/>
        </Storyboard>
      </BeginStoryboard>
      <BeginStoryboard>
        <Storyboard RepeatBehavior="Forever">
          <DoubleAnimation Storyboard.TargetName="rotInner" Storyboard.TargetProperty="Angle" From="0" To="360" Duration="0:0:1.3"/>
          <DoubleAnimation Storyboard.TargetName="rotOuter" Storyboard.TargetProperty="Angle" From="360" To="0" Duration="0:0:2.6"/>
          <DoubleAnimation Storyboard.TargetName="rotOrbit" Storyboard.TargetProperty="Angle" From="0" To="360" Duration="0:0:3.2"/>
          <DoubleAnimation Storyboard.TargetName="barX" Storyboard.TargetProperty="X" From="-90" To="210" Duration="0:0:1.25"/>
        </Storyboard>
      </BeginStoryboard>
      <BeginStoryboard>
        <Storyboard RepeatBehavior="Forever" AutoReverse="True">
          <DoubleAnimation Storyboard.TargetName="glowS" Storyboard.TargetProperty="ScaleX" From="0.9" To="1.1" Duration="0:0:1.2"/>
          <DoubleAnimation Storyboard.TargetName="glowS" Storyboard.TargetProperty="ScaleY" From="0.9" To="1.1" Duration="0:0:1.2"/>
          <DoubleAnimation Storyboard.TargetName="glow" Storyboard.TargetProperty="Opacity" From="0.5" To="1" Duration="0:0:1.2"/>
          <DoubleAnimation Storyboard.TargetName="logoS" Storyboard.TargetProperty="ScaleX" From="1" To="1.07" Duration="0:0:1.1"/>
          <DoubleAnimation Storyboard.TargetName="logoS" Storyboard.TargetProperty="ScaleY" From="1" To="1.07" Duration="0:0:1.1"/>
          <DoubleAnimation Storyboard.TargetName="titleFx" Storyboard.TargetProperty="BlurRadius" From="14" To="30" Duration="0:0:1.2"/>
        </Storyboard>
      </BeginStoryboard>
    </EventTrigger>
  </Window.Triggers>

  <StackPanel x:Name="root" VerticalAlignment="Center" HorizontalAlignment="Center">
    <Grid Width="330" Height="330">
      <!-- halo qui pulse -->
      <Ellipse x:Name="glow" Width="330" Height="330" RenderTransformOrigin="0.5,0.5">
        <Ellipse.RenderTransform><ScaleTransform x:Name="glowS"/></Ellipse.RenderTransform>
        <Ellipse.Fill>
          <RadialGradientBrush>
            <GradientStop Color="#C8E0141C" Offset="0"/>
            <GradientStop Color="#55A0101A" Offset="0.45"/>
            <GradientStop Color="#00000000" Offset="1"/>
          </RadialGradientBrush>
        </Ellipse.Fill>
      </Ellipse>
      <!-- anneau exterieur fin -->
      <Ellipse Width="262" Height="262" StrokeThickness="2.5" RenderTransformOrigin="0.5,0.5">
        <Ellipse.RenderTransform><RotateTransform x:Name="rotOuter"/></Ellipse.RenderTransform>
        <Ellipse.Stroke>
          <LinearGradientBrush StartPoint="0,0" EndPoint="1,1">
            <GradientStop Color="#00000000" Offset="0.15"/>
            <GradientStop Color="#FF8B0000" Offset="0.55"/>
            <GradientStop Color="#00000000" Offset="0.95"/>
          </LinearGradientBrush>
        </Ellipse.Stroke>
      </Ellipse>
      <!-- anneau interieur "comete" -->
      <Ellipse Width="222" Height="222" StrokeThickness="6" RenderTransformOrigin="0.5,0.5">
        <Ellipse.RenderTransform><RotateTransform x:Name="rotInner"/></Ellipse.RenderTransform>
        <Ellipse.Stroke>
          <LinearGradientBrush StartPoint="0,0.5" EndPoint="1,0.5">
            <GradientStop Color="#00FF2A32" Offset="0.05"/>
            <GradientStop Color="#FFFF2A32" Offset="0.5"/>
            <GradientStop Color="#00FF2A32" Offset="0.52"/>
          </LinearGradientBrush>
        </Ellipse.Stroke>
        <Ellipse.Effect><DropShadowEffect Color="#FF1A22" BlurRadius="16" ShadowDepth="0" Opacity="0.9"/></Ellipse.Effect>
      </Ellipse>
      <!-- trois points en orbite -->
      <Grid Width="190" Height="190" RenderTransformOrigin="0.5,0.5">
        <Grid.RenderTransform><RotateTransform x:Name="rotOrbit"/></Grid.RenderTransform>
        <Grid RenderTransformOrigin="0.5,0.5"><Grid.RenderTransform><RotateTransform Angle="0"/></Grid.RenderTransform>
          <Ellipse Width="10" Height="10" Fill="#FF3B42" VerticalAlignment="Top"><Ellipse.Effect><DropShadowEffect Color="#FF3B42" BlurRadius="14" ShadowDepth="0"/></Ellipse.Effect></Ellipse></Grid>
        <Grid RenderTransformOrigin="0.5,0.5"><Grid.RenderTransform><RotateTransform Angle="120"/></Grid.RenderTransform>
          <Ellipse Width="8" Height="8" Fill="#FF3B42" VerticalAlignment="Top"><Ellipse.Effect><DropShadowEffect Color="#FF3B42" BlurRadius="12" ShadowDepth="0"/></Ellipse.Effect></Ellipse></Grid>
        <Grid RenderTransformOrigin="0.5,0.5"><Grid.RenderTransform><RotateTransform Angle="240"/></Grid.RenderTransform>
          <Ellipse Width="6" Height="6" Fill="#FF3B42" VerticalAlignment="Top"><Ellipse.Effect><DropShadowEffect Color="#FF3B42" BlurRadius="10" ShadowDepth="0"/></Ellipse.Effect></Ellipse></Grid>
      </Grid>
      <!-- le logo -->
      <Ellipse x:Name="logo" Width="134" Height="134" RenderTransformOrigin="0.5,0.5">
        <Ellipse.RenderTransform><ScaleTransform x:Name="logoS"/></Ellipse.RenderTransform>
        <Ellipse.Effect><DropShadowEffect Color="#000000" BlurRadius="26" ShadowDepth="0" Opacity="0.7"/></Ellipse.Effect>
      </Ellipse>
    </Grid>
    <TextBlock Text="DarkGPT" FontFamily="Segoe UI Black" FontSize="38" Foreground="White"
               HorizontalAlignment="Center" Margin="0,-6,0,0">
      <TextBlock.Effect><DropShadowEffect x:Name="titleFx" Color="#FF1A22" BlurRadius="18" ShadowDepth="0" Opacity="1"/></TextBlock.Effect>
    </TextBlock>
    <Border Width="210" Height="4" CornerRadius="2" Background="#26FFFFFF" Margin="0,16,0,0" ClipToBounds="True">
      <Rectangle Width="90" HorizontalAlignment="Left" RadiusX="2" RadiusY="2">
        <Rectangle.RenderTransform><TranslateTransform x:Name="barX"/></Rectangle.RenderTransform>
        <Rectangle.Fill>
          <LinearGradientBrush StartPoint="0,0" EndPoint="1,0">
            <GradientStop Color="#00FF2A32" Offset="0"/>
            <GradientStop Color="#FFFF2A32" Offset="0.5"/>
            <GradientStop Color="#00FF2A32" Offset="1"/>
          </LinearGradientBrush>
        </Rectangle.Fill>
      </Rectangle>
    </Border>
  </StackPanel>
</Window>
'@

$win = [Windows.Markup.XamlReader]::Load((New-Object System.Xml.XmlNodeReader $xaml))

# Logo charge depuis le fichier (jamais verrouille)
if (Test-Path -LiteralPath $Logo) {
  $bmp = New-Object System.Windows.Media.Imaging.BitmapImage
  $bmp.BeginInit(); $bmp.CacheOption = 'OnLoad'; $bmp.UriSource = New-Object Uri ((Resolve-Path -LiteralPath $Logo).Path); $bmp.EndInit()
  $brush = New-Object System.Windows.Media.ImageBrush $bmp; $brush.Stretch = 'UniformToFill'
  $win.FindName('logo').Fill = $brush
}

function Close-Splash {
  $fade = New-Object System.Windows.Media.Animation.DoubleAnimation 1, 0, (New-Object System.Windows.Duration ([TimeSpan]::FromMilliseconds(450)))
  $fade.Add_Completed({ $win.Close() })
  $win.BeginAnimation([System.Windows.Window]::OpacityProperty, $fade)
}

$timer = New-Object System.Windows.Threading.DispatcherTimer
$sw = [Diagnostics.Stopwatch]::StartNew()

if ($Snapshot) {
  $timer.Interval = [TimeSpan]::FromMilliseconds($SnapshotMs)
  $timer.Add_Tick({
    $timer.Stop()
    $root = $win.Content; $w = [int]$win.ActualWidth; $h = [int]$win.ActualHeight
    $rtb = New-Object System.Windows.Media.Imaging.RenderTargetBitmap $w, $h, 96, 96, ([System.Windows.Media.PixelFormats]::Pbgra32)
    # fond gris uniquement pour la capture de test (la vraie animation n'a pas de fond)
    $bg = New-Object System.Windows.Shapes.Rectangle; $bg.Fill = [System.Windows.Media.Brushes]::DimGray
    $bg.Measure((New-Object System.Windows.Size $w, $h)); $bg.Arrange((New-Object System.Windows.Rect 0, 0, $w, $h))
    $rtb.Render($bg); $rtb.Render($root)
    $enc = New-Object System.Windows.Media.Imaging.PngBitmapEncoder
    $enc.Frames.Add([System.Windows.Media.Imaging.BitmapFrame]::Create($rtb))
    $fs = [IO.File]::Create($Snapshot); $enc.Save($fs); $fs.Close(); $win.Close()
  })
} else {
  # Vérifie un fichier-drapeau local (instantané) : jamais d'appel réseau sur le thread d'affichage,
  # donc l'animation ne se fige plus.
  $flag = Join-Path $PSScriptRoot '.app-ready'
  Remove-Item -LiteralPath $flag -Force -ErrorAction SilentlyContinue  # part propre
  $timer.Interval = [TimeSpan]::FromMilliseconds(180)
  $timer.Add_Tick({
    if ((Test-Path -LiteralPath $flag) -or $sw.Elapsed.TotalSeconds -gt 90) { $timer.Stop(); Close-Splash }
  })
}

$win.Add_SourceInitialized({ $timer.Start() })
[void]$win.ShowDialog()
