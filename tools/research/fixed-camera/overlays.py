"""Stable dancer colors and collision-free screen-space number labels."""
COLORS = ('#cf3046','#236bb2','#00866a','#9254b0','#c66516','#147f89','#ab3f7e',
          '#667324','#5b57b0','#a34834','#277b52','#965e19','#347291','#875778','#666d79')


def dancer_color(dancer_id):
    return COLORS[(dancer_id-1)%len(COLORS)]


def label_positions(boxes,width,height,label_width=40,label_height=28):
    positions = []
    for box in boxes:
        x = max(0,min(width-label_width,box[0]))
        y = max(0,min(height-label_height,box[1]-label_height-4))
        xs = sorted(set([x,*range(0,max(1,int(width-label_width)+1),label_width+3)]),key=lambda n:abs(n-x))
        ys = sorted(set([y,*range(0,max(1,int(height-label_height)+1),label_height+3)]),key=lambda n:abs(n-y))
        choice = next(((cx,cy) for cy in ys for cx in xs if all(
            cx+label_width+2 <= px or px+label_width+2 <= cx or cy+label_height+2 <= py or py+label_height+2 <= cy
            for px,py in positions)),(x,y))
        positions.append(choice)
    return positions
